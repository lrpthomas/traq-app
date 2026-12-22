<#
.SYNOPSIS
  Dialog front-end for 2026-08-15_bulk-fill-assessments.mjs — collects the TRAQ
  credentials/options in a window, then runs the filler.

.DESCRIPTION
  Uses a WinForms dialog rather than Read-Host on purpose: Read-Host throws in
  non-TTY shells (the same failure mode as `supabase login` inside Claude Code),
  whereas a window works whether launched from a terminal, a shortcut, or an agent.

  Secrets are masked in the dialog, passed to the child process via its environment
  only, and never written to disk, the registry, or shell history.

  Falls back to console prompts automatically if WinForms is unavailable, or use
  -NoGui to force that path (requires a real terminal).

.EXAMPLE
  ./scripts/2026-08-15_run-bulk-fill.ps1

.EXAMPLE
  ./scripts/2026-08-15_run-bulk-fill.ps1 -NoGui
#>
[CmdletBinding()]
param(
    [switch]$NoGui
)

$ErrorActionPreference = 'Stop'

$ScriptDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$FillerPath = Join-Path $ScriptDir '2026-08-15_bulk-fill-assessments.mjs'
# api-keys, not api: the service_role/secret key lives here. The publishable
# (sb_publishable_) key and the Data API pages will both 401 on admin endpoints.
$KeyUrl     = 'https://supabase.com/dashboard/project/kxjsvpqwdhmmczslbtgq/settings/api-keys'

if (-not (Test-Path $FillerPath)) { throw "Filler script not found next to this one: $FillerPath" }
if (-not (Get-Command node -EA SilentlyContinue)) { throw 'node is not on PATH.' }

# Defaults chosen so the common case is just: paste key, type password, click Run.
$defaults = @{
    Email  = 'dev-crta@lrpdm.com'   # must exist as a CanopyGIS profile email, else 403 not_linked
    Count  = '1'
    Lat    = '36.1699'
    Lng    = '-115.1398'
    Mirror = $true
}

function Get-InputsGui {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $f = New-Object Windows.Forms.Form
    $f.Text = 'TRAQ Bulk Fill'
    $f.Size = New-Object Drawing.Size(560, 430)
    $f.StartPosition = 'CenterScreen'
    $f.FormBorderStyle = 'FixedDialog'
    $f.MaximizeBox = $false

    # Layout cursor lives in script scope: Add-Row both reads and advances it, and a
    # function body would otherwise read the parent's copy while advancing script's,
    # stacking every field at the same y.
    $script:f = $f
    $script:y = 18
    function Add-Row([string]$label, [string]$value, [bool]$mask) {
        $l = New-Object Windows.Forms.Label
        $l.Text = $label; $l.Location = "20,$($script:y)"; $l.Size = '150,22'
        $t = New-Object Windows.Forms.TextBox
        $t.Location = "175,$($script:y - 3)"; $t.Size = '345,24'; $t.Text = $value
        if ($mask) { $t.UseSystemPasswordChar = $true }
        $script:f.Controls.AddRange(@($l, $t))
        $script:y += 34
        return $t
    }

    $tKey   = Add-Row 'Service role key *' '' $true
    $tEmail = Add-Row 'Dev email *'        $defaults.Email  $false
    $tPass  = Add-Row 'Dev password *'     '' $true
    $tCount = Add-Row 'How many'           $defaults.Count  $false
    $tLat   = Add-Row 'Centre latitude'    $defaults.Lat    $false
    $tLng   = Add-Row 'Centre longitude'   $defaults.Lng    $false
    $y = $script:y

    $cbMirror = New-Object Windows.Forms.CheckBox
    $cbMirror.Text = 'Mirror into CanopyGIS (creates map points)'
    $cbMirror.Location = "175,$y"; $cbMirror.Size = '345,24'; $cbMirror.Checked = $defaults.Mirror
    $f.Controls.Add($cbMirror); $y += 30

    $cbDry = New-Object Windows.Forms.CheckBox
    $cbDry.Text = 'Dry run (show one row, write nothing)'
    $cbDry.Location = "175,$y"; $cbDry.Size = '345,24'
    $f.Controls.Add($cbDry); $y += 34

    $note = New-Object Windows.Forms.Label
    $note.Text = "The email must already exist as a CanopyGIS profile email,`nor every row returns 403 not_linked. Nothing is saved to disk."
    $note.Location = "20,$y"; $note.Size = '500,40'; $note.ForeColor = 'DimGray'
    $f.Controls.Add($note); $y += 46

    $bKey = New-Object Windows.Forms.Button
    $bKey.Text = 'Get service key...'; $bKey.Location = "20,$y"; $bKey.Size = '150,30'
    $bKey.Add_Click({ Start-Process $KeyUrl }) | Out-Null
    $bOk = New-Object Windows.Forms.Button
    $bOk.Text = 'Run'; $bOk.Location = "340,$y"; $bOk.Size = '85,30'; $bOk.DialogResult = 'OK'
    $bCancel = New-Object Windows.Forms.Button
    $bCancel.Text = 'Cancel'; $bCancel.Location = "435,$y"; $bCancel.Size = '85,30'; $bCancel.DialogResult = 'Cancel'
    $f.Controls.AddRange(@($bKey, $bOk, $bCancel))
    $f.AcceptButton = $bOk; $f.CancelButton = $bCancel

    if ($f.ShowDialog() -ne 'OK') { return $null }

    [pscustomobject]@{
        Key = $tKey.Text.Trim(); Email = $tEmail.Text.Trim(); Password = $tPass.Text
        Count = $tCount.Text.Trim(); Lat = $tLat.Text.Trim(); Lng = $tLng.Text.Trim()
        Mirror = $cbMirror.Checked; DryRun = $cbDry.Checked
    }
}

function Get-InputsConsole {
    Write-Host "Service role key: $KeyUrl" -Fore DarkGray
    $key  = Read-Host 'Service role key' -MaskInput
    $mail = Read-Host "Dev email [$($defaults.Email)]"
    if (-not $mail) { $mail = $defaults.Email }
    $pass = Read-Host 'Dev password' -MaskInput
    $cnt  = Read-Host "How many [$($defaults.Count)]"
    if (-not $cnt) { $cnt = $defaults.Count }
    $mir  = Read-Host 'Mirror into CanopyGIS? [Y/n]'
    [pscustomobject]@{
        Key = $key; Email = $mail; Password = $pass; Count = $cnt
        Lat = $defaults.Lat; Lng = $defaults.Lng
        Mirror = ($mir -notmatch '^[Nn]'); DryRun = $false
    }
}

$inputs = $null
if ($NoGui) {
    $inputs = Get-InputsConsole
} else {
    try { $inputs = Get-InputsGui }
    catch {
        Write-Host "GUI unavailable ($($_.Exception.Message)); falling back to prompts." -Fore Yellow
        $inputs = Get-InputsConsole
    }
}

if (-not $inputs) { Write-Host 'Cancelled.' -Fore Yellow; return }

# Validate before spending a round trip.
$missing = @()
if (-not $inputs.DryRun) {
    if (-not $inputs.Key)      { $missing += 'service role key' }
    if (-not $inputs.Email)    { $missing += 'dev email' }
    if (-not $inputs.Password) { $missing += 'dev password' }
}
if ($missing) { throw "Missing required input: $($missing -join ', ')" }
if ($inputs.Password -and $inputs.Password.Length -lt 8) {
    throw 'Password must be at least 8 characters (the app enforces 8; Supabase enforces 6).'
}

# NOT $args — that is a PowerShell automatic variable.
$nodeArgs = @($FillerPath, '--count', $inputs.Count, '--lat', $inputs.Lat, '--lng', $inputs.Lng)
if ($inputs.Mirror) { $nodeArgs += '--mirror' }
if ($inputs.DryRun) { $nodeArgs += '--dry-run' }

# Scoped to this process only — not persisted, not in shell history.
$env:TRAQ_SERVICE_KEY = $inputs.Key
$env:TRAQ_EMAIL       = $inputs.Email
$env:TRAQ_PASSWORD    = $inputs.Password
$env:TRAQ_URL         = 'https://kxjsvpqwdhmmczslbtgq.supabase.co'

Write-Host ''
Write-Host "Running: node $($nodeArgs -join ' ')" -Fore Cyan
Write-Host ''
# Seeded so the summary below still reports honestly if the call throws before
# $LASTEXITCODE is read -- ErrorActionPreference is Stop, and PowerShell 7.4+
# turns a non-zero native exit into a terminating error by default.
$code = 1
$out = @()
try {
    # Tee: echo live AND keep a copy, so the summary box can show what happened even
    # when this console is buried behind other windows (it always is when launched
    # from a shortcut or an agent, which is how the run "just disappears").
    & node @nodeArgs 2>&1 | ForEach-Object { $line = "$_"; Write-Host $line; $out += $line }
    $code = $LASTEXITCODE
} catch {
    $msg = "node failed to run: $($_.Exception.Message)"
    Write-Host $msg -Fore Red
    $out += $msg
} finally {
    # Always scrub, even on Ctrl-C or a throw.
    Remove-Item Env:TRAQ_SERVICE_KEY, Env:TRAQ_PASSWORD, Env:TRAQ_EMAIL, Env:TRAQ_URL -EA SilentlyContinue
}

Write-Host ''
if ($code -eq 0) { Write-Host 'Finished. Credentials cleared from this session.' -Fore Green }
else { Write-Host "Filler exited with code $code. Credentials cleared." -Fore Red }

# Surface the outcome in a window. Without this the result is invisible whenever the
# console is not on top, which reads as the dialog silently disappearing.
if (-not $NoGui) {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $body = ($out -join "`n")
        if ($body.Length -gt 2000) { $body = $body.Substring($body.Length - 2000) }
        $icon = if ($code -eq 0) { 'Information' } else { 'Error' }
        $title = if ($code -eq 0) { 'TRAQ Bulk Fill — done' } else { "TRAQ Bulk Fill — failed (exit $code)" }
        [System.Windows.Forms.MessageBox]::Show($body, $title, 'OK', $icon) | Out-Null
    } catch { <# console output already printed above #> }
}
