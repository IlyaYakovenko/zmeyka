param(
    [Parameter(Mandatory)][string]$Opponent,
    [string]$Bot = 'http://127.0.0.1:8080',
    [string]$Cli = 'battlesnake',
    [ValidateRange(1, 1000)][int]$Games = 11,
    [ValidateRange(0, 2147482647)][int]$Seed = 9100
)

$ErrorActionPreference = 'Stop'
$wins = $losses = $draws = 0
$gameLog = [System.IO.Path]::GetTempFileName()
try {
    for ($i = 0; $i -lt $Games; $i++) {
        $participants = @('--name', 'Zmeyka', '--url', $Bot, '--name', 'Opponent', '--url', $Opponent)
        if ($i % 2 -eq 1) {
            $participants = @('--name', 'Opponent', '--url', $Opponent, '--name', 'Zmeyka', '--url', $Bot)
        }
        & $Cli play --width 11 --height 11 --gametype standard --map standard --timeout 500 --seed ($Seed + $i) --output $gameLog @participants
        if ($LASTEXITCODE -ne 0) { throw "Battlesnake CLI exited with code $LASTEXITCODE" }
        $final = Get-Content -LiteralPath $gameLog -Tail 1 | ConvertFrom-Json
        $survivors = @($final.board.snakes | Where-Object { $_ })
        if ($survivors.Count -gt 1) { throw 'Final frame contains multiple surviving snakes' }
        if ($survivors.Count -eq 0) { $draws++ }
        elseif ($survivors[0].name -eq 'Zmeyka') { $wins++ }
        elseif ($survivors[0].name -eq 'Opponent') { $losses++ }
        else { throw "Unexpected survivor: $($survivors[0].name)" }
    }
} finally {
    Remove-Item -LiteralPath $gameLog -Force
}
[pscustomobject]@{ Games = $Games; Wins = $wins; Losses = $losses; Draws = $draws; Passed = $wins -gt $losses }
if ($wins -le $losses) { exit 1 }
