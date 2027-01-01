using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using CounterStrikeSharp.API;
using CounterStrikeSharp.API.Core;
using CounterStrikeSharp.API.Core.Attributes.Registration;
using CounterStrikeSharp.API.Modules.Commands;

namespace FragstageAliases;

public sealed class Aliases : BasePlugin
{
    public override string ModuleName => "Fragstage player aliases";
    public override string ModuleVersion => "1.0.0";
    public override string ModuleAuthor => "Fragstage";

    private static readonly Regex MatchPath = new(@"\Afragstage-web-[a-zA-Z0-9]+/match-[0-9]+\.json\z");
    private Dictionary<ulong, string> aliases = new();

    [ConsoleCommand("fragstage_apply_aliases", "Refresh connected players' names for a Fragstage match")]
    public void ApplyMatch(CCSPlayerController? caller, CommandInfo command)
    {
        if (caller != null || command.ArgCount != 2 || !MatchPath.IsMatch(command.GetArg(1)))
            return;

        try
        {
            using var config = JsonDocument.Parse(File.ReadAllText(
                Path.Combine(Server.GameDirectory, "csgo", command.GetArg(1))));
            var next = new Dictionary<ulong, string>();
            foreach (var team in new[] { "team1", "team2" })
            {
                foreach (var entry in config.RootElement.GetProperty(team).GetProperty("players").EnumerateObject())
                {
                    if (ulong.TryParse(entry.Name, NumberStyles.None, CultureInfo.InvariantCulture, out var steamId)
                        && entry.Value.GetString() is { Length: > 0 } name)
                        next.Add(steamId, FitPlayerName(name));
                }
            }

            aliases = next;
            foreach (var player in Utilities.GetPlayers())
                ApplyAlias(player);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException
            or InvalidOperationException or KeyNotFoundException or ArgumentException)
        {
            // Never leave the previous match's aliases active after a broken update.
            aliases.Clear();
            command.ReplyToCommand("[Fragstage Aliases] Could not apply the match aliases.");
        }
    }

    [ConsoleCommand("fragstage_clear_aliases", "Stop refreshing player names between Fragstage matches")]
    public void ClearMatch(CCSPlayerController? caller, CommandInfo command)
    {
        if (caller == null)
            aliases.Clear();
    }

    // CS2 can recreate controllers during a map change. Reapply the current alias when a
    // player connects or spawns; MatchZy's forced-names file still handles new connections.
    [GameEventHandler]
    public HookResult OnConnect(EventPlayerConnectFull connection, GameEventInfo info)
    {
        if (connection.Userid is { IsValid: true } player)
            Server.NextFrame(() => ApplyAlias(player));
        return HookResult.Continue;
    }

    [GameEventHandler]
    public HookResult OnSpawn(EventPlayerSpawn spawn, GameEventInfo info)
    {
        if (spawn.Userid is { IsValid: true } player)
            ApplyAlias(player);
        return HookResult.Continue;
    }

    private void ApplyAlias(CCSPlayerController player)
    {
        if (!player.IsValid || player.Connected != PlayerConnectedState.Connected || player.IsBot || player.IsHLTV ||
            !aliases.TryGetValue(player.SteamID, out var name) || player.PlayerName == name)
            return;

        player.PlayerName = name;
        Utilities.SetStateChanged(player, "CBasePlayerController", "m_iszPlayerName");
    }

    private static string FitPlayerName(string name)
    {
        // The networked field is a 128-byte char array, including its terminating NUL.
        var bytes = 0;
        var length = 0;
        foreach (var rune in name.EnumerateRunes())
        {
            bytes += rune.Utf8SequenceLength;
            if (bytes >= 128)
                return name[..length];
            length += rune.Utf16SequenceLength;
        }
        return name;
    }
}
