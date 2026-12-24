using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Godot;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal sealed partial class ResourceService
{
    public const string LogTag = "[STS2Remote]";
    public static ResourceService Instance { get; } = new();

    private const int ManifestFormatVersion = 9;
    private const string RecipesResourceName = "Sts2Remote.Data.resource-recipes.json";
    private static readonly TimeSpan GameThreadTimeout = TimeSpan.FromSeconds(30);
    private static readonly Regex CtexPathRegex = new("path(?:\\.[a-z0-9_]+)?=\"res://([^\"]+\\.ctex)\"", RegexOptions.Compiled);

    private static readonly Lazy<byte[]> RecipeBytes = new(() =>
    {
        using var stream = typeof(ResourceService).Assembly.GetManifestResourceStream(RecipesResourceName)
            ?? throw new InvalidOperationException($"Missing embedded resource: {RecipesResourceName}");
        using var memory = new MemoryStream();
        stream.CopyTo(memory);
        return memory.ToArray();
    });

    private static readonly Lazy<RecipeDocument> Recipes = new(() =>
        JsonSerializer.Deserialize<RecipeDocument>(RecipeBytes.Value, ManifestJsonOptions) ?? new RecipeDocument());

    private static readonly Lazy<string> RecipeHash = new(() =>
        Convert.ToHexString(SHA256.HashData(RecipeBytes.Value))[..16].ToLowerInvariant());

    private static readonly string[] ExcludePrefixes =
    {
        "images/relics/",
        "images/powers/",
        "images/potions/",
        "images/orbs/",
        "images/map/",
        "images/packed/intents/",
        "addons/"
    };

    private static readonly HashSet<string> ExcludeExact = new(StringComparer.Ordinal)
    {
        "images/icon_1024"
    };

    private static readonly string[] KeepAtlasPrefixes =
    {
        "images/atlases/card_atlas_"
    };

    private readonly object _manifestGate = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _keyLocks = new(StringComparer.Ordinal);
    private readonly object _decodedCacheGate = new();
    private readonly Dictionary<string, DecodedImage> _decodedCache = new(StringComparer.Ordinal);
    private readonly LinkedList<string> _decodedLru = new();
    private long _decodedCacheBytes;
    private const long MaxDecodedCacheBytes = 256L * 1024 * 1024;
    private ManifestDocument? _manifest;
    private string? _cacheRoot;

    private ResourceService()
    {
    }

    public async Task<Dictionary<string, object?>> GetManifestAsync()
    {
        var manifest = await EnsureManifestAsync().ConfigureAwait(false);
        var entries = new Dictionary<string, object?>(manifest.Entries.Count, StringComparer.Ordinal);
        foreach (var pair in manifest.Entries)
        {
            entries[pair.Key] = new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["width"] = pair.Value.Width,
                ["height"] = pair.Value.Height,
                ["size"] = pair.Value.Size
            };
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["format"] = manifest.Format,
            ["version"] = manifest.Version,
            ["generated_at"] = manifest.GeneratedAt,
            ["count"] = manifest.Entries.Count,
            ["asset_url"] = "/resources/asset?key={key}",
            ["entries"] = entries
        };
    }

    public async Task<(byte[] Bytes, bool CacheHit)> GetAssetAsync(string key, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new ApiException(400, "invalid_request", "key is required.");
        }

        var manifest = await EnsureManifestAsync().ConfigureAwait(false);
        if (!manifest.Entries.TryGetValue(key, out var entry))
        {
            throw new ApiException(404, "resource_not_found", "Resource key was not found in the manifest.", new { key });
        }

        var cacheFile = GetCacheFile(key, manifest.Version);
        if (TryReadCache(cacheFile, out var cached))
        {
            return (cached, true);
        }

        var keyLock = _keyLocks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await keyLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (TryReadCache(cacheFile, out cached))
            {
                return (cached, true);
            }

            var pckPath = FindPckPath()
                ?? throw new ApiException(503, "resource_unavailable", "Could not locate SlayTheSpire2.pck next to the game executable.");
            var ctexPath = entry.Ctex;

            byte[]? bytes = entry.Transform == null ? TryExtractEmbeddedWebp(pckPath, entry) : null;
            string? lastError = null;

            if (bytes == null || bytes.Length == 0)
            {
                try
                {
                    if (entry.Transform != null)
                    {
                        bytes = await GameThread.RunAsync(
                            () => ExtractDerivedBytes(pckPath, entry, key),
                            GameThreadTimeout,
                            "resource-derive").ConfigureAwait(false);
                    }
                    else
                    {
                        bytes = await GameThread.RunAsync(
                            () => ExtractTextureBytes(pckPath, entry),
                            GameThreadTimeout,
                            "resource-extract").ConfigureAwait(false);
                    }
                }
                catch (Exception ex)
                {
                    lastError = ex.Message;
                }
            }

            if (bytes == null || bytes.Length == 0)
            {
                throw new ApiException(500, "resource_extract_failed", "Failed to extract the resource texture.", new
                {
                    key,
                    ctex = ctexPath,
                    error = lastError
                });
            }

            WriteCacheAtomic(cacheFile, bytes);
            return (bytes, false);
        }
        finally
        {
            keyLock.Release();
        }
    }

    private async Task<ManifestDocument> EnsureManifestAsync()
    {
        var existing = _manifest;
        if (existing != null)
        {
            return existing;
        }

        await Task.Run(() => { }).ConfigureAwait(false);
        lock (_manifestGate)
        {
            if (_manifest != null)
            {
                return _manifest;
            }

            var pckPath = FindPckPath();
            if (pckPath == null)
            {
                throw new ApiException(503, "resource_unavailable", "Could not locate SlayTheSpire2.pck next to the game executable.");
            }

            var fileInfo = new FileInfo(pckPath);
            var version = $"v{ManifestFormatVersion}-{RecipeHash.Value}-{fileInfo.LastWriteTimeUtc.Ticks:x}-{fileInfo.Length:x}";
            var cachePath = Path.Combine(GetCacheRoot(), "resources-manifest.json");
            if (File.Exists(cachePath))
            {
                try
                {
                    var cached = JsonSerializer.Deserialize<ManifestDocument>(File.ReadAllText(cachePath, Encoding.UTF8), ManifestJsonOptions);
                    if (cached != null
                        && cached.Format == "webp"
                        && cached.Version == version
                        && cached.Entries.Count > 0)
                    {
                        _manifest = cached;
                        return cached;
                    }
                }
                catch (Exception ex)
                {
                    Log.Warn($"{LogTag} ignoring unreadable resource manifest cache: {ex.Message}");
                }
            }

            var manifest = BuildManifest(pckPath, fileInfo, version);
            try
            {
                WriteAtomic(cachePath, JsonSerializer.SerializeToUtf8Bytes(manifest, ManifestJsonOptions));
            }
            catch (Exception ex)
            {
                Log.Warn($"{LogTag} failed to cache resource manifest: {ex.Message}");
            }

            _manifest = manifest;
            Log.Info($"{LogTag} resource manifest built: {manifest.Entries.Count} textures from {pckPath}");
            return manifest;
        }
    }

    private static ManifestDocument BuildManifest(string pckPath, FileInfo pckInfo, string version)
    {
        var (fileBase, entries) = ReadPckDirectory(pckPath);
        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        using var reader = new BinaryReader(stream, Encoding.UTF8, leaveOpen: true);

        var manifest = new ManifestDocument
        {
            Format = "webp",
            Version = version,
            GeneratedAt = DateTime.UtcNow.ToString("O")
        };

        var sourceCtex = new Dictionary<string, string>(StringComparer.Ordinal);
        var sourceDims = new Dictionary<string, (uint Width, uint Height)>(StringComparer.Ordinal);
        foreach (var pair in entries)
        {
            var path = pair.Key;
            if (!path.EndsWith(".png.import", StringComparison.Ordinal))
            {
                continue;
            }

            var source = path[..^".import".Length];
            var importEntry = pair.Value;
            if (importEntry.Size == 0 || importEntry.Size > 1024 * 1024)
            {
                continue;
            }

            stream.Seek((long)(fileBase + importEntry.Offset), SeekOrigin.Begin);
            var text = Encoding.UTF8.GetString(reader.ReadBytes((int)importEntry.Size));
            var match = CtexPathRegex.Match(text);
            if (!match.Success)
            {
                continue;
            }

            var ctexPath = match.Groups[1].Value;
            if (!entries.TryGetValue(ctexPath, out var ctexEntry) || ctexEntry.Size == 0)
            {
                continue;
            }

            uint width = 0;
            uint height = 0;
            if (ctexEntry.Size >= 16)
            {
                stream.Seek((long)(fileBase + ctexEntry.Offset), SeekOrigin.Begin);
                var ctexHeader = reader.ReadBytes(16);
                if (ctexHeader.Length >= 16)
                {
                    width = BitConverter.ToUInt32(ctexHeader, 8);
                    height = BitConverter.ToUInt32(ctexHeader, 12);
                }
            }

            sourceCtex[source] = ctexPath;
            if (width > 0 && height > 0)
            {
                sourceDims[source] = (width, height);
            }

            if (IsExcludedSource(source))
            {
                continue;
            }

            var key = StripExtension(source);
            if (string.IsNullOrEmpty(key))
            {
                continue;
            }

            if (!manifest.Entries.ContainsKey(key))
            {
                manifest.Entries[key] = new ManifestEntry
                {
                    Ctex = ctexPath,
                    Size = (long)ctexEntry.Size,
                    Offset = (long)(fileBase + ctexEntry.Offset),
                    Width = width,
                    Height = height
                };
            }
        }

        void AddDerived(string key, RecipeTransform recipe)
        {
            if (string.IsNullOrEmpty(recipe.Source) || !sourceCtex.TryGetValue(recipe.Source, out var ctexPath))
            {
                Log.Warn($"{LogTag} resource recipe source not found: {key} -> {recipe.Source}");
                return;
            }

            if (!entries.TryGetValue(ctexPath, out var ctexEntry) || ctexEntry.Size == 0)
            {
                Log.Warn($"{LogTag} resource recipe ctex missing: {key} -> {ctexPath}");
                return;
            }

            sourceDims.TryGetValue(recipe.Source, out var dims);
            ComputeDerivedSize(recipe, dims.Width, dims.Height, out var outWidth, out var outHeight);
            manifest.Entries[key] = new ManifestEntry
            {
                Ctex = ctexPath,
                Size = (long)ctexEntry.Size,
                Offset = (long)(fileBase + ctexEntry.Offset),
                Width = outWidth,
                Height = outHeight,
                Transform = recipe
            };
        }

        var recipes = Recipes.Value;
        foreach (var pair in recipes.Icons)
        {
            AddDerived("icons/" + pair.Key, pair.Value);
        }

        foreach (var pair in recipes.CardNative)
        {
            AddDerived("card-native/" + pair.Key, pair.Value);
        }

        var keys = manifest.Entries.Keys.ToList();
        keys.Sort(StringComparer.Ordinal);
        var ordered = new Dictionary<string, ManifestEntry>(keys.Count, StringComparer.Ordinal);
        foreach (var key in keys)
        {
            ordered[key] = manifest.Entries[key];
        }

        manifest.Entries = ordered;
        return manifest;
    }

    private static (ulong FileBase, Dictionary<string, PckEntry> Entries) ReadPckDirectory(string pckPath)
    {
        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        using var reader = new BinaryReader(stream, Encoding.UTF8, leaveOpen: true);

        var header = reader.ReadBytes(40);
        if (header.Length < 40 || header[0] != 'G' || header[1] != 'D' || header[2] != 'P' || header[3] != 'C')
        {
            throw new ApiException(500, "resource_manifest_failed", "SlayTheSpire2.pck is not a Godot pack file.");
        }

        var fileBase = BitConverter.ToUInt64(header, 24);
        var dirOffset = BitConverter.ToUInt64(header, 32);
        stream.Seek((long)dirOffset, SeekOrigin.Begin);
        var count = reader.ReadUInt32();
        var entries = new Dictionary<string, PckEntry>((int)Math.Min(count, 200000), StringComparer.Ordinal);

        for (var i = 0; i < count; i++)
        {
            var pathLen = reader.ReadUInt32();
            var pathBytes = reader.ReadBytes((int)pathLen);
            var path = Encoding.UTF8.GetString(pathBytes).TrimEnd('\0');
            var pad = (4 - (int)(pathLen % 4)) % 4;
            if (pad > 0)
            {
                reader.ReadBytes(pad);
            }

            var offset = reader.ReadUInt64();
            var size = reader.ReadUInt64();
            reader.ReadBytes(16); // md5
            var flags = reader.ReadUInt32();
            entries[path] = new PckEntry(path, offset, size, flags);
        }

        return (fileBase, entries);
    }

    private static void ComputeDerivedSize(RecipeTransform recipe, uint sourceWidth, uint sourceHeight, out uint width, out uint height)
    {
        long w = sourceWidth;
        long h = sourceHeight;
        if (recipe.Rect is { Length: 4 } rect)
        {
            w = Math.Max(0, rect[2]);
            h = Math.Max(0, rect[3]);
        }

        if (recipe.Trim)
        {
            w = 0;
            h = 0;
        }

        if (recipe.Resize is { Length: 2 } resize && resize[0] > 0 && resize[1] > 0)
        {
            w = resize[0];
            h = resize[1];
        }
        else if (!recipe.Trim && recipe.Fit is { Length: 2 } fit && fit[0] > 0 && fit[1] > 0 && w > 0 && h > 0)
        {
            var scale = Math.Min(fit[0] / (double)w, fit[1] / (double)h);
            w = Math.Max(1, (long)Math.Round(w * scale, MidpointRounding.AwayFromZero));
            h = Math.Max(1, (long)Math.Round(h * scale, MidpointRounding.AwayFromZero));
        }
        else if (recipe.Trim && recipe.Fit is { Length: 2 } fitBox && fitBox[0] > 0 && fitBox[1] > 0)
        {
            w = fitBox[0];
            h = fitBox[1];
        }

        if (recipe.Canvas is { Length: 2 } canvas && canvas[0] > 0 && canvas[1] > 0)
        {
            w = canvas[0];
            h = canvas[1];
        }

        width = (uint)Math.Clamp(w, 0, int.MaxValue);
        height = (uint)Math.Clamp(h, 0, int.MaxValue);
    }

    private static string StripExtension(string path)
    {
        var slash = path.LastIndexOf('/');
        var dot = path.LastIndexOf('.');
        return dot > slash ? path[..dot] : path;
    }

    private static bool IsExcludedSource(string source)
    {
        if (ExcludeExact.Contains(source))
        {
            return true;
        }

        foreach (var prefix in ExcludePrefixes)
        {
            if (source.StartsWith(prefix, StringComparison.Ordinal))
            {
                return true;
            }
        }

        if (source.StartsWith("images/atlases/", StringComparison.Ordinal))
        {
            foreach (var keep in KeepAtlasPrefixes)
            {
                if (source.StartsWith(keep, StringComparison.Ordinal))
                {
                    return false;
                }
            }
            return true;
        }

        return false;
    }

    private static byte[]? ExtractTextureBytes(string pckPath, ManifestEntry entry)
    {
        if (entry.Offset <= 0 || entry.Size < 52)
        {
            return null;
        }

        // Decode the base mip directly from the PCK. Texture2D.GetImage() returned
        // corrupted alpha rows on some mipmapped BC7 textures (e.g. vfx_power_up).

        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        stream.Seek(entry.Offset, SeekOrigin.Begin);
        var raw = new byte[entry.Size];
        var read = 0;
        while (read < raw.Length)
        {
            var chunk = stream.Read(raw, read, raw.Length - read);
            if (chunk <= 0)
            {
                return null;
            }
            read += chunk;
        }

        if (raw[0] != 'G' || raw[1] != 'S' || raw[2] != 'T' || raw[3] != '2')
        {
            return null;
        }

        var width = (int)BitConverter.ToUInt32(raw, 8);
        var height = (int)BitConverter.ToUInt32(raw, 12);
        var format = BitConverter.ToUInt32(raw, 48);
        var blocksX = (width + 3) / 4;
        var blocksY = (height + 3) / 4;
        var baseSize = format switch
        {
            17 => blocksX * blocksY * 8,
            19 or 22 => blocksX * blocksY * 16,
            _ => 0
        };
        if (width <= 0 || height <= 0 || baseSize <= 0 || raw.Length < 52 + baseSize)
        {
            return null;
        }

        var payload = new byte[baseSize];
        Buffer.BlockCopy(raw, 52, payload, 0, baseSize);
        var godotFormat = format switch
        {
            17 => Image.Format.Dxt1,
            19 => Image.Format.Dxt5,
            _ => Image.Format.BptcRgba
        };
        using var image = Image.CreateFromData(width, height, false, godotFormat, payload);
        image.Decompress();
        if (image.GetFormat() != Image.Format.Rgba8)
        {
            image.Convert(Image.Format.Rgba8);
        }

        var lossy = Math.Max(width, height) > 128;
        return image.SaveWebpToBuffer(lossy, 0.82f);
    }

    private static byte[]? TryExtractEmbeddedWebp(string pckPath, ManifestEntry entry)
    {
        // Some ctex files store the WebP payload directly (format 5) starting at byte 56,
        // with the payload length at byte 52. Returning those original WebP bytes keeps
        // them lossless and avoids re-encoding a large texture.
        if (entry.Offset <= 0 || entry.Size < 60)
        {
            return null;
        }

        try
        {
            using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
            var header = new byte[60];
            stream.Seek(entry.Offset, SeekOrigin.Begin);
            if (stream.Read(header, 0, header.Length) != header.Length)
            {
                return null;
            }

            if (header[56] != 'R' || header[57] != 'I' || header[58] != 'F' || header[59] != 'F')
            {
                return null;
            }

            var webpLen = BitConverter.ToUInt32(header, 52);
            if (webpLen <= 0 || webpLen > entry.Size - 56 || webpLen > 64 * 1024 * 1024)
            {
                return null;
            }

            var result = new byte[webpLen];
            stream.Seek(entry.Offset + 56, SeekOrigin.Begin);
            var read = 0;
            while (read < result.Length)
            {
                var chunk = stream.Read(result, read, result.Length - read);
                if (chunk <= 0)
                {
                    return null;
                }
                read += chunk;
            }
            return result;
        }
        catch
        {
            return null;
        }
    }

    private static Image DecodeImageFromPck(string pckPath, ManifestEntry entry)
    {
        if (entry.Offset <= 0 || entry.Size < 52 || entry.Size > 128L * 1024 * 1024)
        {
            throw new InvalidOperationException("Invalid ctex entry bounds.");
        }

        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        stream.Seek(entry.Offset, SeekOrigin.Begin);
        var raw = new byte[(int)entry.Size];
        var read = 0;
        while (read < raw.Length)
        {
            var chunk = stream.Read(raw, read, raw.Length - read);
            if (chunk <= 0)
            {
                throw new EndOfStreamException("Unexpected end of PCK while reading ctex.");
            }
            read += chunk;
        }

        if (raw[0] != 'G' || raw[1] != 'S' || raw[2] != 'T' || raw[3] != '2')
        {
            throw new InvalidOperationException("Source texture is not a GST2 ctex.");
        }

        var width = (int)BitConverter.ToUInt32(raw, 8);
        var height = (int)BitConverter.ToUInt32(raw, 12);
        var format = BitConverter.ToUInt32(raw, 48);
        if (width <= 0 || height <= 0)
        {
            throw new InvalidOperationException("Source texture has invalid dimensions.");
        }

        byte[]? webp = null;
        if (raw.Length >= 60 && raw[56] == 'R' && raw[57] == 'I' && raw[58] == 'F' && raw[59] == 'F')
        {
            var length = BitConverter.ToUInt32(raw, 52);
            if (length > 0 && 56L + length <= raw.Length)
            {
                webp = new byte[length];
                Buffer.BlockCopy(raw, 56, webp, 0, (int)length);
            }
        }
        else if (raw.Length >= 56 && raw[52] == 'R' && raw[53] == 'I' && raw[54] == 'F' && raw[55] == 'F')
        {
            var length = Math.Min(raw.Length - 52, 64 * 1024 * 1024);
            webp = new byte[length];
            Buffer.BlockCopy(raw, 52, webp, 0, length);
        }

        if (webp != null)
        {
            var image = new Image();
            var error = image.LoadWebpFromBuffer(webp);
            if (error != Error.Ok)
            {
                image.Dispose();
                throw new InvalidOperationException($"Failed to decode embedded WebP: {error}");
            }
            if (image.GetFormat() != Image.Format.Rgba8)
            {
                image.Convert(Image.Format.Rgba8);
            }
            return image;
        }

        if (format is 17 or 19 or 22)
        {
            var blocksX = (width + 3) / 4;
            var blocksY = (height + 3) / 4;
            var baseSize = format == 17 ? blocksX * blocksY * 8 : blocksX * blocksY * 16;
            if (raw.Length < 52 + baseSize)
            {
                throw new InvalidOperationException("Source texture is truncated.");
            }
            var payload = new byte[baseSize];
            Buffer.BlockCopy(raw, 52, payload, 0, baseSize);
            var godotFormat = format switch
            {
                17 => Image.Format.Dxt1,
                19 => Image.Format.Dxt5,
                _ => Image.Format.BptcRgba
            };
            var image = Image.CreateFromData(width, height, false, godotFormat, payload);
            image.Decompress();
            if (image.GetFormat() != Image.Format.Rgba8)
            {
                image.Convert(Image.Format.Rgba8);
            }
            return image;
        }

        throw new InvalidOperationException($"Unsupported ctex format {format}.");
    }

    private DecodedImage GetDecodedSourceImage(string pckPath, ManifestEntry entry)
    {
        var cacheKey = entry.Ctex;
        lock (_decodedCacheGate)
        {
            if (_decodedCache.TryGetValue(cacheKey, out var cached))
            {
                TouchDecodedCacheLocked(cacheKey);
                return cached;
            }
        }

        using var image = DecodeImageFromPck(pckPath, entry);
        var width = image.GetWidth();
        var height = image.GetHeight();
        var data = image.GetData();
        var decoded = new DecodedImage(data, width, height);
        if (data.LongLength >= 256 * 1024)
        {
            lock (_decodedCacheGate)
            {
                if (_decodedCache.TryGetValue(cacheKey, out var existing))
                {
                    TouchDecodedCacheLocked(cacheKey);
                    return existing;
                }
                _decodedCache[cacheKey] = decoded;
                _decodedLru.AddLast(cacheKey);
                _decodedCacheBytes += data.LongLength;
                while (_decodedCacheBytes > MaxDecodedCacheBytes && _decodedLru.First != null)
                {
                    var oldest = _decodedLru.First.Value;
                    _decodedLru.RemoveFirst();
                    if (_decodedCache.Remove(oldest, out var removed))
                    {
                        _decodedCacheBytes -= removed.Data.LongLength;
                    }
                }
            }
        }
        return decoded;
    }

    private void TouchDecodedCacheLocked(string key)
    {
        var node = _decodedLru.Find(key);
        if (node == null)
        {
            _decodedLru.AddLast(key);
            return;
        }
        if (node != _decodedLru.Last)
        {
            _decodedLru.Remove(node);
            _decodedLru.AddLast(node);
        }
    }

    private static byte[]? ExtractDerivedBytes(string pckPath, ManifestEntry entry, string key)
    {
        var transform = entry.Transform ?? throw new InvalidOperationException("Missing recipe transform.");
        var source = Instance.GetDecodedSourceImage(pckPath, entry);
        var data = source.Data;
        var width = source.Width;
        var height = source.Height;

        if (transform.Rect is { Length: 4 } rect)
        {
            var x = Math.Clamp(rect[0], 0, width);
            var y = Math.Clamp(rect[1], 0, height);
            var w = Math.Clamp(rect[2], 0, width - x);
            var h = Math.Clamp(rect[3], 0, height - y);
            if (w <= 0 || h <= 0)
            {
                return null;
            }
            data = CropRgba(data, width, height, x, y, w, h);
            width = w;
            height = h;
        }

        if (transform.Trim)
        {
            if (!TryFindTrimBounds(data, width, height, 8, out var bx, out var by, out var bw, out var bh))
            {
                return null;
            }
            if (bx != 0 || by != 0 || bw != width || bh != height)
            {
                data = CropRgba(data, width, height, bx, by, bw, bh);
                width = bw;
                height = bh;
            }
        }

        if (transform.Pad > 0)
        {
            data = PadRgba(data, width, height, transform.Pad, out width, out height);
        }

        if (transform.Recolor is { Length: 9 } recolor)
        {
            if (ReferenceEquals(data, source.Data))
            {
                data = (byte[])data.Clone();
            }
            RecolorRgba(data, recolor);
        }

        if (transform.Resize is { Length: 2 } resize && resize[0] > 0 && resize[1] > 0)
        {
            if (resize[0] != width || resize[1] != height)
            {
                (data, width, height) = ResizeRgba(data, width, height, resize[0], resize[1]);
            }
        }

        if (transform.Fit is { Length: 2 } fit && fit[0] > 0 && fit[1] > 0)
        {
            var scale = Math.Min(fit[0] / (double)width, fit[1] / (double)height);
            var nw = Math.Max(1, (int)Math.Round(width * scale));
            var nh = Math.Max(1, (int)Math.Round(height * scale));
            if (nw != width || nh != height)
            {
                (data, width, height) = ResizeRgba(data, width, height, nw, nh);
            }
        }

        if (transform.Canvas is { Length: 2 } canvas && canvas[0] > 0 && canvas[1] > 0)
        {
            data = CanvasRgba(data, width, height, canvas[0], canvas[1], out width, out height);
        }

        using var image = Image.CreateFromData(width, height, false, Image.Format.Rgba8, data);
        var cardNative = key.StartsWith("card-native/", StringComparison.Ordinal);
        var lossy = cardNative || Math.Max(width, height) > 128;
        return image.SaveWebpToBuffer(lossy, cardNative ? 0.92f : 0.82f);
    }

    private static byte[] CropRgba(byte[] data, int width, int height, int x, int y, int w, int h)
    {
        var result = new byte[w * h * 4];
        var rowBytes = w * 4;
        for (var row = 0; row < h; row++)
        {
            Buffer.BlockCopy(data, ((y + row) * width + x) * 4, result, row * rowBytes, rowBytes);
        }
        return result;
    }

    private static bool TryFindTrimBounds(byte[] data, int width, int height, int threshold, out int x, out int y, out int w, out int h)
    {
        var minX = width;
        var minY = height;
        var maxX = -1;
        var maxY = -1;
        for (var yy = 0; yy < height; yy++)
        {
            var rowBase = yy * width * 4;
            for (var xx = 0; xx < width; xx++)
            {
                if (data[rowBase + xx * 4 + 3] > threshold)
                {
                    if (xx < minX) minX = xx;
                    if (xx > maxX) maxX = xx;
                    if (yy < minY) minY = yy;
                    if (yy > maxY) maxY = yy;
                }
            }
        }

        if (maxX < minX)
        {
            x = y = w = h = 0;
            return false;
        }

        x = minX;
        y = minY;
        w = maxX - minX + 1;
        h = maxY - minY + 1;
        return true;
    }

    private static byte[] PadRgba(byte[] data, int width, int height, int pad, out int outWidth, out int outHeight)
    {
        outWidth = width + pad * 2;
        outHeight = height + pad * 2;
        var result = new byte[outWidth * outHeight * 4];
        var rowBytes = width * 4;
        for (var row = 0; row < height; row++)
        {
            Buffer.BlockCopy(data, row * rowBytes, result, ((row + pad) * outWidth + pad) * 4, rowBytes);
        }
        return result;
    }

    private static void RecolorRgba(byte[] data, float[] matrix)
    {
        for (var i = 0; i < data.Length; i += 4)
        {
            var r = data[i] / 255.0;
            var g = data[i + 1] / 255.0;
            var b = data[i + 2] / 255.0;
            for (var c = 0; c < 3; c++)
            {
                var v = matrix[c * 3] * r + matrix[c * 3 + 1] * g + matrix[c * 3 + 2] * b;
                if (v < 0) v = 0;
                else if (v > 1) v = 1;
                data[i + c] = (byte)(v * 255.0 + 0.5);
            }
        }
    }

    private static (byte[] Data, int Width, int Height) ResizeRgba(byte[] data, int width, int height, int newWidth, int newHeight)
    {
        using var image = Image.CreateFromData(width, height, false, Image.Format.Rgba8, data);
        image.Resize(newWidth, newHeight, Image.Interpolation.Lanczos);
        return (image.GetData(), image.GetWidth(), image.GetHeight());
    }

    private static byte[] CanvasRgba(byte[] data, int width, int height, int canvasWidth, int canvasHeight, out int outWidth, out int outHeight)
    {
        outWidth = canvasWidth;
        outHeight = canvasHeight;
        var result = new byte[canvasWidth * canvasHeight * 4];
        var ox = (canvasWidth - width) / 2;
        var oy = (canvasHeight - height) / 2;
        var srcX0 = ox < 0 ? -ox : 0;
        var srcY0 = oy < 0 ? -oy : 0;
        var dstX0 = ox < 0 ? 0 : ox;
        var dstY0 = oy < 0 ? 0 : oy;
        var copyW = Math.Min(width - srcX0, canvasWidth - dstX0);
        var copyH = Math.Min(height - srcY0, canvasHeight - dstY0);
        if (copyW <= 0 || copyH <= 0)
        {
            return result;
        }
        var copyBytes = copyW * 4;
        for (var row = 0; row < copyH; row++)
        {
            Buffer.BlockCopy(data, ((srcY0 + row) * width + srcX0) * 4, result, ((dstY0 + row) * canvasWidth + dstX0) * 4, copyBytes);
        }
        return result;
    }

    private string GetCacheRoot()
    {
        if (_cacheRoot != null)
        {
            return _cacheRoot;
        }

        var userRoot = ProjectSettings.GlobalizePath("user://");
        _cacheRoot = Path.Combine(userRoot, "sts2-remote-cache");
        Directory.CreateDirectory(_cacheRoot);
        Log.Info($"{LogTag} cache root: {_cacheRoot}");
        return _cacheRoot;
    }

    private string GetCacheFile(string key, string version)
    {
        var relative = key.Replace('/', Path.DirectorySeparatorChar);
        var safeVersion = string.Concat(version.Where(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_'));
        return Path.Combine(GetCacheRoot(), "resources", safeVersion, relative + ".webp");
    }

    private static bool TryReadCache(string path, out byte[] bytes)
    {
        try
        {
            if (File.Exists(path))
            {
                var info = new FileInfo(path);
                if (info.Length > 0)
                {
                    bytes = File.ReadAllBytes(path);
                    return true;
                }
            }
        }
        catch
        {
            // fall through to extraction
        }

        bytes = Array.Empty<byte>();
        return false;
    }

    private static void WriteCacheAtomic(string path, byte[] bytes)
    {
        try
        {
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }

            var temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(temp, bytes);
            File.Move(temp, path, overwrite: true);
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} failed to write resource cache {path}: {ex.Message}");
        }
    }

    private static void WriteAtomic(string path, byte[] bytes)
    {
        var dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir))
        {
            Directory.CreateDirectory(dir);
        }

        var temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
        File.WriteAllBytes(temp, bytes);
        File.Move(temp, path, overwrite: true);
    }

    private static string? FindPckPath()
    {
        var executable = OS.GetExecutablePath();
        var dir = string.IsNullOrEmpty(executable) ? null : Path.GetDirectoryName(executable);
        var candidates = new List<string>();
        if (!string.IsNullOrEmpty(dir))
        {
            candidates.Add(Path.Combine(dir, "SlayTheSpire2.pck"));
            var parent = Path.GetDirectoryName(dir);
            if (!string.IsNullOrEmpty(parent))
            {
                candidates.Add(Path.Combine(parent, "SlayTheSpire2.pck"));
            }
        }

        foreach (var candidate in candidates)
        {
            if (File.Exists(candidate))
            {
                return candidate;
            }
        }

        if (!string.IsNullOrEmpty(dir))
        {
            try
            {
                var pck = Directory.EnumerateFiles(dir, "*.pck").OrderByDescending(f => new FileInfo(f).Length).FirstOrDefault();
                if (!string.IsNullOrEmpty(pck))
                {
                    return pck;
                }
            }
            catch
            {
                // ignore
            }
        }

        return null;
    }

    private sealed record PckEntry(string Path, ulong Offset, ulong Size, uint Flags);

    private sealed class ManifestDocument
    {
        public string Format { get; set; } = "webp";
        public string Version { get; set; } = string.Empty;
        public string GeneratedAt { get; set; } = string.Empty;
        public Dictionary<string, ManifestEntry> Entries { get; set; } = new(StringComparer.Ordinal);
    }

    private sealed record DecodedImage(byte[] Data, int Width, int Height);

    private sealed class RecipeDocument
    {
        public int Version { get; set; }
        public Dictionary<string, RecipeTransform> Icons { get; set; } = new(StringComparer.Ordinal);
        public Dictionary<string, RecipeTransform> CardNative { get; set; } = new(StringComparer.Ordinal);
    }

    private sealed class RecipeTransform
    {
        public string Source { get; set; } = string.Empty;
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public int[]? Rect { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public bool Trim { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public int Pad { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public int[]? Resize { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public int[]? Fit { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public int[]? Canvas { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public float[]? Recolor { get; set; }
    }

    private sealed class ManifestEntry
    {
        public string Ctex { get; set; } = string.Empty;
        public long Size { get; set; }
        public long Offset { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public uint Width { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public uint Height { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public RecipeTransform? Transform { get; set; }
    }

    private static readonly JsonSerializerOptions ManifestJsonOptions = new()
    {
        WriteIndented = false,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };
}