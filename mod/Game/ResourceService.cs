using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Godot;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal sealed class ResourceService
{
    public const string LogTag = "[STS2Remote]";
    public static ResourceService Instance { get; } = new();

    private static readonly TimeSpan GameThreadTimeout = TimeSpan.FromSeconds(15);
    private static readonly Regex CtexPathRegex = new("path(?:\\.[a-z0-9_]+)?=\"res://([^\"]+\\.ctex)\"", RegexOptions.Compiled);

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

            byte[]? bytes = TryExtractEmbeddedWebp(pckPath, entry);
            string? lastError = null;

            if (bytes == null || bytes.Length == 0)
            {
                try
                {
                    bytes = await GameThread.RunAsync(
                        () => ExtractTextureBytes(pckPath, entry),
                        GameThreadTimeout,
                        "resource-extract").ConfigureAwait(false);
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
            var version = $"v7-{fileInfo.LastWriteTimeUtc.Ticks:x}-{fileInfo.Length:x}";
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

        var manifest = new ManifestDocument
        {
            Format = "webp",
            Version = version,
            GeneratedAt = DateTime.UtcNow.ToString("O")
        };

        var keys = new List<string>();
        foreach (var pair in entries)
        {
            var path = pair.Key;
            if (!path.EndsWith(".png.import", StringComparison.Ordinal))
            {
                continue;
            }

            var source = path[..^".import".Length];
            if (IsExcludedSource(source))
            {
                continue;
            }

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

            var key = StripExtension(source);
            if (string.IsNullOrEmpty(key))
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

            if (!manifest.Entries.ContainsKey(key))
            {
                keys.Add(key);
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

        var ordered = new Dictionary<string, ManifestEntry>(keys.Count, StringComparer.Ordinal);
        keys.Sort(StringComparer.Ordinal);
        foreach (var key in keys)
        {
            ordered[key] = manifest.Entries[key];
        }
        manifest.Entries = ordered;
        return manifest;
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

    private sealed class ManifestEntry
    {
        public string Ctex { get; set; } = string.Empty;
        public long Size { get; set; }
        public long Offset { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public uint Width { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public uint Height { get; set; }
    }

    private static readonly JsonSerializerOptions ManifestJsonOptions = new()
    {
        WriteIndented = false,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };
}