# Exercise the production helper with Word-like collections, without opening Word or its message window.
$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot '../java/word/word-win.ps1'
$source = [IO.File]::ReadAllText((Resolve-Path $path))
. ([scriptblock]::Create($source.Substring(0, $source.IndexOf('# ---------- main loop'))))

function Expect($actual, $expected) {
    $a = ConvertTo-Json -InputObject $actual -Depth 5 -Compress
    $b = ConvertTo-Json -InputObject $expected -Depth 5 -Compress
    if ($a -cne $b) { throw "Expected $b, got $a" }
}

$emoji = [char]::ConvertFromUtf32(0x1F600)
$value = ('x' * 254) + $emoji + ('y' * 254)
$chunks = @(Split-Property $value)
Expect $chunks.Count 3
Expect $chunks[0].Length 254
Expect $chunks[1].Length 255
Expect ($chunks -join '') $value
Expect @(Split-Property '').Count 0

function New-Fields {
    $collection = [pscustomobject]@{ rows = (New-List) }
    $collection | Add-Member ScriptProperty Count { $this.rows.Count }
    $collection | Add-Member ScriptMethod Item { param($i) $this.rows[$i - 1] }
    $collection | Add-Member ScriptMethod Add {
        param($where, $type, $text, $keep)
        if ($type -ne 35 -or -not $keep) { throw 'wrong field type' }
        $note = [pscustomobject]@{ Index = $where.note; Reference = @{ Start = $where.Start } }
        $note | Add-Member ScriptMethod Item { param($i) $this }
        $f = [pscustomobject]@{ parent = $this; Code = @{ Text = $text; Start = $where.Start }
            Result = @{ End = $where.Start + 2; Footnotes = $note; Endnotes = $note } }
        $f | Add-Member ScriptMethod Unlink { $this.parent.rows.Remove($this) }
        $f | Add-Member ScriptMethod Delete { $this.parent.rows.Remove($this) }
        [void]$this.rows.Add($f)
        return $f
    }
    return $collection
}

$body = New-Fields
$foot = New-Fields
$end = New-Fields
$stories = [pscustomobject]@{ tables = @{ 2 = $foot; 3 = $end } }
$stories | Add-Member ScriptMethod Item { param($i) @{ Fields = $this.tables[$i] } }
$selection = @{ StoryType = 2; Start = 80; End = 80; Range = @{ StoryType = 2; Start = 80; note = 9 } }
$script:doc = @{ Fields = $body; StoryRanges = $stories; ActiveWindow = @{ Selection = $selection } }
[void]$body.Add(@{ Start = 10 }, 35, ' ADDIN ZOTERO_ITEM first ', $true)
[void]$body.Add(@{ Start = 20 }, 35, ' PAGE ', $true)
[void]$body.Add(@{ Start = 30 }, 35, ' ADDIN ZOTERO_ITEM second ', $true)
[void]$foot.Add(@{ Start = 40; note = 3 }, 35, ' ADDIN ZOTERO_ITEM foot ', $true)
[void]$end.Add(@{ Start = 50; note = 5 }, 35, ' ADDIN ZOTERO_ITEM end ', $true)

Expect (Add-Field 'Field') @('F1:2', 'TEMP', 9)
Expect $foot.Count 2
Expect (Get-CursorField 'Field') @('F1:2', 'TEMP', 9)
$rows = Get-Fields 'Field'
Expect $rows[0] @('F0:1', 'F0:3', 'F1:1', 'F2:1', 'F1:2')
Expect $rows[2] @(0, 0, 3, 5, 9)
Remove-Code 'F0:1'
Remove-Code 'F0:3'
Expect $body.Count 1
Expect ($body.Item(1).Code.Text) ' PAGE '
Invoke-Request @{ method = 'Field.delete'; args = @('F1:1') }
Expect (Get-Field 'F1:2').Code.Text ' ADDIN ZOTERO_TEMP '
Expect (Get-Field 'F2:1').Code.Text ' ADDIN ZOTERO_ITEM end '

$marks = [pscustomobject]@{ Range = @{ Text = 'temp' }; deleted = $false }
$marks | Add-Member ScriptMethod Item { param($name) $this }
$marks | Add-Member ScriptMethod Delete { $this.deleted = $true }
$script:doc.Bookmarks = $marks
function Set-Property($name, $value) { $script:removedProperty = @($name, $value) }
Invoke-Request @{ method = 'Field.delete'; args = @('B:ZOTERO_BREF_test') }
Expect $marks.deleted $true
Expect $marks.Range.Text ''
Expect $script:removedProperty @('ZOTERO_BREF_test', '')
'ok'
