using System.Text.Json;

namespace Sts2Remote.Game;

internal static partial class DataExportService
{
    private const string HoverTipsResource = "Sts2Remote.Data.hover-tips.json";
    private const string AssetsResource = "Sts2Remote.Data.assets.json";
    private const string ResourceRecipesResource = "Sts2Remote.Data.resource-recipes.json";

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
        var result = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (var property in document.RootElement.EnumerateObject())
        {
            result[property.Name] = property.Value.Clone();
        }

        var resourceFiles = new Dictionary<string, string>(StringComparer.Ordinal);
        using var recipesStream = OpenEmbeddedResource(ResourceRecipesResource);
        using var recipesDocument = JsonDocument.Parse(recipesStream);
        if (recipesDocument.RootElement.TryGetProperty("icons", out var icons) && icons.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in icons.EnumerateObject())
            {
                resourceFiles[property.Name] = "api/resources/asset?key=" + Uri.EscapeDataString("icons/" + property.Name);
            }
        }

        result["resource_files"] = resourceFiles;
        return result;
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