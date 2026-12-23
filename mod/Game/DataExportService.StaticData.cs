using System.Text.Json;

namespace Sts2Remote.Game;

internal static partial class DataExportService
{
    private const string HoverTipsResource = "Sts2Remote.Data.hover-tips.json";
    private const string AssetsResource = "Sts2Remote.Data.assets.json";

    private static object ExportHoverTips()
    {
        using var stream = OpenEmbeddedResource(HoverTipsResource);
        using var document = JsonDocument.Parse(stream);
        var root = document.RootElement;
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["models"] = ReadJsonProperty(root, "model_hover_tips"),
            ["dynamic_models"] = ReadJsonProperty(root, "model_hover_tips_dynamic"),
            ["dynamic_rules"] = ReadJsonProperty(root, "model_dynamic_rules")
        };
    }

    private static object ExportAssets()
    {
        using var stream = OpenEmbeddedResource(AssetsResource);
        using var document = JsonDocument.Parse(stream);
        return document.RootElement.Clone();
    }

    private static Stream OpenEmbeddedResource(string name)
    {
        return typeof(DataExportService).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"Embedded resource {name} was not found.");
    }

    private static JsonElement ReadJsonProperty(JsonElement root, string name)
    {
        if (root.TryGetProperty(name, out var value))
        {
            return value.Clone();
        }

        using var fallback = JsonDocument.Parse("{}");
        return fallback.RootElement.Clone();
    }
}