using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal sealed partial class ResourceService
{
    private const int SpineFormatVersion = 1;
    private static readonly Regex ResPathRegex = new("path=\"res://([^\"]+)\"", RegexOptions.Compiled);
    private static readonly Regex TresAtlasPathRegex = new("path=\"res://([^\"]+\\.atlas)\"", RegexOptions.Compiled);
    private static readonly Regex TresSkelPathRegex = new("path=\"res://([^\"]+\\.skel)\"", RegexOptions.Compiled);

    private readonly object _spineGate = new();
    private SpineIndexDocument? _spineIndex;

    public async Task<Dictionary<string, object?>> GetSpineManifestAsync()
    {
        var index = await EnsureSpineIndexAsync().ConfigureAwait(false);
        var entries = new Dictionary<string, object?>(index.Entries.Count, StringComparer.Ordinal);
        foreach (var pair in index.Entries)
        {
            entries[pair.Key] = BuildSpineEntryPayload(pair.Value);
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["format"] = index.Format,
            ["version"] = index.Version,
            ["generated_at"] = index.GeneratedAt,
            ["count"] = index.Entries.Count,
            ["bundle_url"] = "/resources/spine/bundle?key={key}",
            ["asset_url"] = "/resources/asset?key={key}",
            ["entries"] = entries
        };
    }

    public async Task<Dictionary<string, object?>> GetSpineBundleAsync(string key, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new ApiException(400, "invalid_request", "key is required.");
        }

        var normalizedKey = NormalizeSpineKey(key);
        var index = await EnsureSpineIndexAsync().ConfigureAwait(false);
        if (!index.Entries.TryGetValue(normalizedKey, out var entry))
        {
            throw new ApiException(404, "spine_not_found", "Spine skeleton key was not found in the spine manifest.", new { key = normalizedKey });
        }

        cancellationToken.ThrowIfCancellationRequested();
        var pckPath = FindPckPath()
            ?? throw new ApiException(503, "resource_unavailable", "Could not locate SlayTheSpire2.pck next to the game executable.");
        var skelBytes = ReadPckBytesAt(pckPath, entry.SkelFileOffset, entry.SkelSize);

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["format"] = "spine",
            ["version"] = index.Version,
            ["key"] = normalizedKey,
            ["skel_path"] = entry.SkelPath,
            ["atlas_path"] = entry.AtlasPath,
            ["skel_size"] = entry.SkelSize,
            ["atlas"] = entry.AtlasText,
            ["bin"] = Convert.ToBase64String(skelBytes),
            ["bin_encoding"] = "base64",
            ["textures"] = BuildSpineTexturesPayload(entry.Textures)
        };
    }

    private async Task<SpineIndexDocument> EnsureSpineIndexAsync()
    {
        var existing = _spineIndex;
        if (existing != null)
        {
            return existing;
        }

        var manifest = await EnsureManifestAsync().ConfigureAwait(false);
        lock (_spineGate)
        {
            if (_spineIndex != null)
            {
                return _spineIndex;
            }

            var pckPath = FindPckPath()
                ?? throw new ApiException(503, "resource_unavailable", "Could not locate SlayTheSpire2.pck next to the game executable.");
            var fileInfo = new FileInfo(pckPath);
            var version = $"spine-v{SpineFormatVersion}-{fileInfo.LastWriteTimeUtc.Ticks:x}-{fileInfo.Length:x}";
            var index = BuildSpineIndex(pckPath, version, manifest);
            _spineIndex = index;
            Log.Info($"{LogTag} spine manifest built: {index.Entries.Count} skeletons from {pckPath}");
            return index;
        }
    }

    private static SpineIndexDocument BuildSpineIndex(string pckPath, string version, ManifestDocument manifest)
    {
        var (fileBase, entries) = ReadPckDirectory(pckPath);
        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        using var reader = new BinaryReader(stream, Encoding.UTF8, leaveOpen: true);

        string? ReadText(string path, int maxBytes)
        {
            if (!entries.TryGetValue(path, out var entry) || entry.Size == 0 || entry.Size > (ulong)maxBytes)
            {
                return null;
            }

            stream.Seek((long)(fileBase + entry.Offset), SeekOrigin.Begin);
            return Encoding.UTF8.GetString(reader.ReadBytes((int)entry.Size));
        }

        // *_skel_data.tres 里记录了骨架和 SpineAtlasResource 的绑定关系；
        // 部分骨架（如 orb、多段蜈蚣、test_subject 火焰）文件名与图集不同，需要靠它解析。
        var atlasCandidates = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var path in entries.Keys.Where(p => p.EndsWith("_skel_data.tres", StringComparison.Ordinal)).OrderBy(p => p, StringComparer.Ordinal))
        {
            var text = ReadText(path, 1024 * 1024);
            if (string.IsNullOrEmpty(text))
            {
                continue;
            }

            var atlasMatch = TresAtlasPathRegex.Match(text);
            var skelMatch = TresSkelPathRegex.Match(text);
            if (!atlasMatch.Success || !skelMatch.Success)
            {
                continue;
            }

            var skelSource = atlasCandidates.GetValueOrDefault(skelMatch.Groups[1].Value)
                ?? (atlasCandidates[skelMatch.Groups[1].Value] = new HashSet<string>(StringComparer.Ordinal));
            skelSource.Add(atlasMatch.Groups[1].Value);
        }

        var index = new SpineIndexDocument
        {
            Format = "spine",
            Version = version,
            GeneratedAt = DateTime.UtcNow.ToString("O")
        };

        var skelImportPaths = entries.Keys
            .Where(p => p.EndsWith(".skel.import", StringComparison.Ordinal))
            .OrderBy(p => p, StringComparer.Ordinal)
            .ToList();

        foreach (var importPath in skelImportPaths)
        {
            var skelSource = importPath[..^".import".Length];
            var key = StripExtension(skelSource);
            var skelImportText = ReadText(importPath, 64 * 1024);
            if (string.IsNullOrEmpty(skelImportText))
            {
                Log.Warn($"{LogTag} spine skel import unreadable: {importPath}");
                continue;
            }

            var skelPathMatch = ResPathRegex.Match(skelImportText);
            if (!skelPathMatch.Success || !entries.TryGetValue(skelPathMatch.Groups[1].Value, out var skelEntry) || skelEntry.Size == 0 || skelEntry.Size > 64UL * 1024 * 1024)
            {
                Log.Warn($"{LogTag} spine skeleton missing in pck: {key}");
                continue;
            }

            var atlasSource = ResolveSpineAtlas(entries, atlasCandidates, skelSource);
            if (atlasSource == null)
            {
                Log.Warn($"{LogTag} spine atlas missing for skeleton: {key}");
                continue;
            }

            var atlasImportText = ReadText(atlasSource + ".import", 64 * 1024);
            var atlasPathMatch = atlasImportText == null ? Match.Empty : ResPathRegex.Match(atlasImportText);
            if (!atlasPathMatch.Success)
            {
                Log.Warn($"{LogTag} spine atlas import unreadable: {atlasSource}.import");
                continue;
            }

            var atlasJson = ReadText(atlasPathMatch.Groups[1].Value, 4 * 1024 * 1024);
            if (string.IsNullOrEmpty(atlasJson))
            {
                Log.Warn($"{LogTag} spine atlas json unreadable: {atlasPathMatch.Groups[1].Value}");
                continue;
            }

            string atlasText;
            try
            {
                using var atlasDoc = JsonDocument.Parse(atlasJson);
                if (!atlasDoc.RootElement.TryGetProperty("atlas_data", out var atlasData) || atlasData.ValueKind != JsonValueKind.String)
                {
                    Log.Warn($"{LogTag} spine atlas json has no atlas_data: {atlasPathMatch.Groups[1].Value}");
                    continue;
                }
                atlasText = atlasData.GetString() ?? string.Empty;
            }
            catch (Exception ex)
            {
                Log.Warn($"{LogTag} spine atlas json invalid: {ex.Message}");
                continue;
            }

            var textures = BuildSpineTextureRefs(entries, manifest, key, atlasSource, atlasText);
            index.Entries[key] = new SpineEntry
            {
                SkelPath = skelSource,
                AtlasPath = atlasSource,
                SkelFileOffset = (long)(fileBase + skelEntry.Offset),
                SkelSize = (long)skelEntry.Size,
                AtlasText = atlasText,
                Textures = textures
            };
        }

        var ordered = new Dictionary<string, SpineEntry>(index.Entries.Count, StringComparer.Ordinal);
        foreach (var key in index.Entries.Keys.OrderBy(k => k, StringComparer.Ordinal))
        {
            ordered[key] = index.Entries[key];
        }
        index.Entries = ordered;
        return index;
    }

    private static string? ResolveSpineAtlas(
        Dictionary<string, PckEntry> entries,
        Dictionary<string, HashSet<string>> atlasCandidates,
        string skelSource)
    {
        var sameName = skelSource[..^".skel".Length] + ".atlas";
        if (entries.ContainsKey(sameName + ".import"))
        {
            return sameName;
        }

        var dir = DirectoryOf(skelSource);
        if (atlasCandidates.TryGetValue(skelSource, out var candidates))
        {
            var sameDir = candidates
                .Where(a => DirectoryOf(a) == dir && entries.ContainsKey(a + ".import"))
                .OrderBy(a => a, StringComparer.Ordinal)
                .FirstOrDefault();
            if (sameDir != null)
            {
                return sameDir;
            }

            var any = candidates
                .Where(a => entries.ContainsKey(a + ".import"))
                .OrderBy(a => a, StringComparer.Ordinal)
                .FirstOrDefault();
            if (any != null)
            {
                return any;
            }
        }

        var dirAtlases = entries.Keys
            .Where(p => p.EndsWith(".atlas.import", StringComparison.Ordinal))
            .Select(p => p[..^".import".Length])
            .Where(a => DirectoryOf(a) == dir)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(a => a, StringComparer.Ordinal)
            .ToList();
        return dirAtlases.Count == 1 ? dirAtlases[0] : null;
    }

    private static List<SpineTextureRef> BuildSpineTextureRefs(
        Dictionary<string, PckEntry> entries,
        ManifestDocument manifest,
        string skeletonKey,
        string atlasSource,
        string atlasText)
    {
        var result = new List<SpineTextureRef>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var lines = atlasText.Replace("\r\n", "\n").Split('\n');
        var dir = DirectoryOf(atlasSource);

        for (var i = 0; i < lines.Length - 1; i++)
        {
            // Spine atlas 的贴图页标题是唯一一个下一行以 "size:" 开头的非缩进行。
            if (!lines[i + 1].StartsWith("size:", StringComparison.Ordinal))
            {
                continue;
            }

            var page = lines[i].Trim();
            if (page.Length == 0 || !seen.Add(page))
            {
                continue;
            }

            var pageSource = dir.Length == 0 ? page : dir + "/" + page;
            var textureKey = StripExtension(pageSource);
            manifest.Entries.TryGetValue(textureKey, out var textureEntry);
            if (textureEntry == null)
            {
                Log.Warn($"{LogTag} spine texture not in resource manifest: {skeletonKey} -> {textureKey}");
            }

            result.Add(new SpineTextureRef
            {
                Page = page,
                Key = textureKey,
                Width = textureEntry?.Width ?? 0,
                Height = textureEntry?.Height ?? 0,
                Size = textureEntry?.Size ?? 0
            });
        }

        return result;
    }

    private static Dictionary<string, object?> BuildSpineEntryPayload(SpineEntry entry)
    {
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["skel_path"] = entry.SkelPath,
            ["atlas_path"] = entry.AtlasPath,
            ["skel_size"] = entry.SkelSize,
            ["textures"] = BuildSpineTexturesPayload(entry.Textures)
        };
    }

    private static List<Dictionary<string, object?>> BuildSpineTexturesPayload(List<SpineTextureRef> textures)
    {
        var result = new List<Dictionary<string, object?>>(textures.Count);
        foreach (var texture in textures)
        {
            result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["page"] = texture.Page,
                ["key"] = texture.Key,
                ["width"] = texture.Width,
                ["height"] = texture.Height,
                ["size"] = texture.Size
            });
        }
        return result;
    }

    private static string NormalizeSpineKey(string key)
    {
        var result = key.Trim().Replace('\\', '/').TrimStart('/');
        if (result.EndsWith(".skel.import", StringComparison.Ordinal))
        {
            result = result[..^".skel.import".Length];
        }
        else if (result.EndsWith(".skel", StringComparison.Ordinal))
        {
            result = result[..^".skel".Length];
        }
        return result;
    }

    private static string DirectoryOf(string path)
    {
        var slash = path.LastIndexOf('/');
        return slash >= 0 ? path[..slash] : string.Empty;
    }

    private static byte[] ReadPckBytesAt(string pckPath, long absoluteOffset, long size)
    {
        if (absoluteOffset <= 0 || size <= 0 || size > 64L * 1024 * 1024)
        {
            throw new ApiException(500, "spine_extract_failed", "Invalid spine skeleton entry bounds.");
        }

        using var stream = new FileStream(pckPath, FileMode.Open, System.IO.FileAccess.Read, FileShare.ReadWrite);
        stream.Seek(absoluteOffset, SeekOrigin.Begin);
        var result = new byte[size];
        var read = 0;
        while (read < result.Length)
        {
            var chunk = stream.Read(result, read, result.Length - read);
            if (chunk <= 0)
            {
                throw new ApiException(500, "spine_extract_failed", "Unexpected end of PCK while reading spine skeleton.");
            }
            read += chunk;
        }
        return result;
    }

    private sealed class SpineIndexDocument
    {
        public string Format { get; set; } = "spine";
        public string Version { get; set; } = string.Empty;
        public string GeneratedAt { get; set; } = string.Empty;
        public Dictionary<string, SpineEntry> Entries { get; set; } = new(StringComparer.Ordinal);
    }

    private sealed class SpineEntry
    {
        public string SkelPath { get; set; } = string.Empty;
        public string AtlasPath { get; set; } = string.Empty;
        [JsonIgnore]
        public long SkelFileOffset { get; set; }
        public long SkelSize { get; set; }
        [JsonIgnore]
        public string AtlasText { get; set; } = string.Empty;
        public List<SpineTextureRef> Textures { get; set; } = new();
    }

    private sealed class SpineTextureRef
    {
        public string Page { get; set; } = string.Empty;
        public string Key { get; set; } = string.Empty;
        public uint Width { get; set; }
        public uint Height { get; set; }
        public long Size { get; set; }
    }
}