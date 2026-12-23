using System.Collections;
using System.Reflection;
using System.Text.RegularExpressions;
using MegaCrit.Sts2.Core.Localization;

namespace Sts2Remote.Game;

internal static partial class DataExportService
{
    private static readonly Regex AncientKeyRegex = new(
        @"^(?<event>[^.]+)\.talk\.(?<who>[^.]+)\.(?<group>[^.]+)-(?<turn>\d+)r?\.(?<speaker>ancient|char)$",
        RegexOptions.Compiled);

    private static readonly FieldInfo? LocTablesField = typeof(LocManager).GetField(
        "_tables", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly FieldInfo? LocTranslationsField = typeof(LocTable).GetField(
        "_translations", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly FieldInfo? LocFallbackField = typeof(LocTable).GetField(
        "_fallback", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

    private static object ExportLocalization()
    {
        var manager = LocManager.Instance;
        var language = string.IsNullOrWhiteSpace(manager?.Language) ? "eng" : manager!.Language;
        var tables = new SortedDictionary<string, SortedDictionary<string, string>>(StringComparer.Ordinal);
        if (manager != null && LocTablesField?.GetValue(manager) is IEnumerable rawTables)
        {
            foreach (var item in rawTables)
            {
                if (item is DictionaryEntry entry && entry.Key is string name && entry.Value is LocTable table)
                {
                    tables[name] = ReadLocTable(table);
                }
                else if (item is KeyValuePair<string, LocTable> pair)
                {
                    tables[pair.Key] = ReadLocTable(pair.Value);
                }
            }
        }

        return new
        {
            language,
            tables
        };
    }

    private static object ExportAncientDialogues()
    {
        var source = new SortedDictionary<string, string>(StringComparer.Ordinal);
        try
        {
            var manager = LocManager.Instance;
            if (manager != null)
            {
                var table = manager.GetTable("ancients");
                source = ReadLocTable(table);
            }
        }
        catch
        {
            // Empty map is a valid response before localization is loaded.
        }

        var grouped = new Dictionary<string, Dictionary<string, Dictionary<string, List<DialogueEntry>>>>(StringComparer.Ordinal);
        foreach (var pair in source)
        {
            var match = AncientKeyRegex.Match(pair.Key);
            if (!match.Success)
            {
                continue;
            }

            var eventId = match.Groups["event"].Value;
            var who = match.Groups["who"].Value;
            var group = match.Groups["group"].Value;
            if (!int.TryParse(match.Groups["turn"].Value, out var turn))
            {
                continue;
            }

            var text = MarkupRegex.Replace(pair.Value ?? string.Empty, string.Empty).Trim();
            if (string.IsNullOrEmpty(text))
            {
                continue;
            }

            if (!grouped.TryGetValue(eventId, out var byWho))
            {
                byWho = new Dictionary<string, Dictionary<string, List<DialogueEntry>>>(StringComparer.Ordinal);
                grouped[eventId] = byWho;
            }
            if (!byWho.TryGetValue(who, out var byGroup))
            {
                byGroup = new Dictionary<string, List<DialogueEntry>>(StringComparer.Ordinal);
                byWho[who] = byGroup;
            }
            if (!byGroup.TryGetValue(group, out var lines))
            {
                lines = new List<DialogueEntry>();
                byGroup[group] = lines;
            }

            lines.Add(new DialogueEntry(turn, match.Groups["speaker"].Value, text));
        }

        var result = new SortedDictionary<string, SortedDictionary<string, List<List<DialogueLine>>>>(StringComparer.Ordinal);
        foreach (var eventPair in grouped.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            var whoMap = new SortedDictionary<string, List<List<DialogueLine>>>(StringComparer.Ordinal);
            foreach (var whoPair in eventPair.Value.OrderBy(pair => pair.Key, StringComparer.Ordinal))
            {
                var groups = new List<List<DialogueLine>>();
                foreach (var group in whoPair.Value.Keys
                             .OrderBy(GroupSortKey)
                             .ThenBy(key => key, StringComparer.Ordinal))
                {
                    groups.Add(whoPair.Value[group]
                        .OrderBy(line => line.Turn)
                        .Select(line => new DialogueLine
                        {
                            speaker = line.Speaker,
                            text = line.Text
                        })
                        .ToList());
                }
                whoMap[whoPair.Key] = groups;
            }
            result[eventPair.Key] = whoMap;
        }

        return result;
    }

    private static (int Bucket, int Number) GroupSortKey(string group)
    {
        return int.TryParse(group, out var number) ? (0, number) : (1, 0);
    }

    private static SortedDictionary<string, string> ReadLocTable(LocTable table)
    {
        var entries = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (LocFallbackField?.GetValue(table) is LocTable fallback)
        {
            foreach (var pair in ReadLocTable(fallback))
            {
                entries[pair.Key] = pair.Value;
            }
        }

        if (LocTranslationsField?.GetValue(table) is IEnumerable<KeyValuePair<string, string>> typed)
        {
            foreach (var pair in typed)
            {
                entries[pair.Key] = pair.Value;
            }
        }
        else if (LocTranslationsField?.GetValue(table) is IDictionary raw)
        {
            foreach (DictionaryEntry pair in raw)
            {
                if (pair.Key is string key && pair.Value is string value)
                {
                    entries[key] = value;
                }
            }
        }

        return entries;
    }

    private readonly record struct DialogueEntry(int Turn, string Speaker, string Text);

    private sealed class DialogueLine
    {
        public string speaker { get; init; } = string.Empty;
        public string text { get; init; } = string.Empty;
    }
}