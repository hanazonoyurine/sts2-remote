using System.Text.Json;
using Godot;
using MegaCrit.Sts2.Core.Saves;

namespace Sts2Remote.Game;

/// <summary>
/// Answers JSON-path lookups against the live current_run.save. The web UI only asks
/// for a handful of scalar fields (act ids, ancient ids, visited coords, history), so
/// parsing the small save file on demand is cheap and always up to date.
/// </summary>
internal static class SaveQueryService
{
    private const string CurrentRunSave = "current_run.save";

    public static Dictionary<string, object?> Query(IReadOnlyList<string> paths)
    {
        var result = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (paths.Count == 0)
        {
            return result;
        }

        JsonDocument? document = null;
        try
        {
            var savesDir = SaveManager.Instance.GetProfileScopedPath("saves");
            var filePath = string.IsNullOrWhiteSpace(savesDir) ? null : $"{savesDir.TrimEnd('/')}/{CurrentRunSave}";
            if (!string.IsNullOrWhiteSpace(filePath) && filePath.StartsWith("user://", StringComparison.Ordinal))
            {
                filePath = ProjectSettings.GlobalizePath(filePath);
            }
            if (!string.IsNullOrWhiteSpace(filePath) && File.Exists(filePath))
            {
                var json = File.ReadAllText(filePath);
                document = JsonDocument.Parse(json);
            }
        }
        catch
        {
            document = null;
        }

        using (document)
        {
            foreach (var rawPath in paths.Take(64))
            {
                var path = (rawPath ?? string.Empty).Trim();
                if (path.Length == 0)
                {
                    continue;
                }

                result[path] = document != null ? Resolve(document.RootElement, path) : null;
            }
        }

        return result;
    }

    private static object? Resolve(JsonElement root, string path)
    {
        var current = root;
        foreach (var segment in path.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            if (current.ValueKind == JsonValueKind.Object)
            {
                if (current.TryGetProperty(segment, out var property))
                {
                    current = property;
                    continue;
                }

                // Save fields are usually PascalCase/snake_case; accept case-insensitive lookup too.
                var matched = false;
                foreach (var candidate in current.EnumerateObject())
                {
                    if (string.Equals(candidate.Name, segment, StringComparison.OrdinalIgnoreCase))
                    {
                        current = candidate.Value;
                        matched = true;
                        break;
                    }
                }
                if (matched)
                {
                    continue;
                }
                return null;
            }

            if (current.ValueKind == JsonValueKind.Array && int.TryParse(segment, out var index))
            {
                if (index >= 0 && index < current.GetArrayLength())
                {
                    current = current[index];
                    continue;
                }
            }

            return null;
        }

        return ToClrValue(current);
    }

    private static object? ToClrValue(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Null:
            case JsonValueKind.Undefined:
                return null;
            case JsonValueKind.True:
                return true;
            case JsonValueKind.False:
                return false;
            case JsonValueKind.Number:
                if (element.TryGetInt64(out var longValue))
                {
                    return longValue;
                }
                return element.GetDouble();
            case JsonValueKind.String:
                return element.GetString();
            default:
                return element.Clone();
        }
    }
}