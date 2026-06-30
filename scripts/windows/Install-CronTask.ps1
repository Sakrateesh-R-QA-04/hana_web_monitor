<#
.SYNOPSIS
    Registers Windows Scheduled Tasks so the Hana Web Monitor cron
    survives VS Code being closed.

.DESCRIPTION
    Creates two tasks:

      1. HanaMonitor-App        Runs the Next.js server (which owns the
                                in-process cron loop — uptime monitor,
                                compat worker, Slack notifier, sitemap
                                sync) at boot, restarts if it crashes.

      2. HanaMonitor-Cleanup    Runs `npm run db:cleanup` once an hour
                                to invoke dbo.run_monitoring_cleanup
                                (the SQL retention proc).

    Both run as the current user. Use Task Scheduler GUI to change
    the run-as account or other policy bits afterwards.

.EXAMPLE
    # From an ADMIN PowerShell prompt:
    cd "C:\Users\sakrateesh\Desktop\Monitoring System"
    powershell -ExecutionPolicy Bypass -File scripts\windows\Install-CronTask.ps1

.PARAMETER ProjectRoot
    Defaults to the script's grandparent (the repo root).

.PARAMETER Mode
    'dev'  → runs `npm run dev` (Turbopack, watches files, slow first req)
    'prod' → assumes you've run `npm run build`; runs `npm run start`
              (faster, no rebuild, recommended for "set and forget")
#>

param(
    [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
    [ValidateSet('dev', 'prod')]
    [string]$Mode = 'prod'
)

function Assert-Admin {
    $current = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($current)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Error "This script must run from an elevated (Administrator) PowerShell."
        exit 2
    }
}
Assert-Admin

Write-Host "Project root: $ProjectRoot"
Write-Host "Mode        : $Mode"
Write-Host ""

# Locate npm.cmd — Task Scheduler can't resolve PATH lookups for some user contexts.
$npmCmd = (Get-Command npm.cmd -ErrorAction Stop).Source
Write-Host "npm path    : $npmCmd"

# ── Task 1: long-running app (cron daemon lives inside it) ────────────
$appCmd = if ($Mode -eq 'prod') { 'start' } else { 'dev' }
$appAction = New-ScheduledTaskAction `
    -Execute $npmCmd `
    -Argument "run $appCmd" `
    -WorkingDirectory $ProjectRoot

# Trigger AT STARTUP (Task Scheduler restarts on boot).
$appTrigger = New-ScheduledTaskTrigger -AtStartup

# Settings: restart on failure (10x with 1-min gap), no time limit, run hidden.
$appSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Days 365) `
    -RestartCount 10 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable `
    -Hidden

# Run as the current user with highest privileges (so the npm process
# can write into the project dir + spawn Playwright).
$principal = New-ScheduledTaskPrincipal `
    -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType S4U `
    -RunLevel Highest

$appTaskName = 'HanaMonitor-App'
Register-ScheduledTask `
    -TaskName $appTaskName `
    -Action $appAction `
    -Trigger $appTrigger `
    -Settings $appSettings `
    -Principal $principal `
    -Description "Runs `npm run $appCmd` so the in-process cron loop runs without VS Code." `
    -Force | Out-Null
Write-Host "✓ Registered task: $appTaskName"

# ── Task 2: hourly retention cleanup (pure SQL via npm run db:cleanup) ─
$cleanupAction = New-ScheduledTaskAction `
    -Execute $npmCmd `
    -Argument "run db:cleanup" `
    -WorkingDirectory $ProjectRoot

# Hourly trigger from now until forever.
$cleanupTrigger = New-ScheduledTaskTrigger `
    -Once `
    -At (Get-Date).AddMinutes(2) `
    -RepetitionInterval (New-TimeSpan -Hours 1)

$cleanupSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -StartWhenAvailable

$cleanupTaskName = 'HanaMonitor-Cleanup'
Register-ScheduledTask `
    -TaskName $cleanupTaskName `
    -Action $cleanupAction `
    -Trigger $cleanupTrigger `
    -Settings $cleanupSettings `
    -Principal $principal `
    -Description "Hourly EXEC dbo.run_monitoring_cleanup — prunes old monitoring_logs and alerts." `
    -Force | Out-Null
Write-Host "✓ Registered task: $cleanupTaskName"

Write-Host ""
Write-Host "Done. Tasks created in: Task Scheduler → Task Scheduler Library"
Write-Host ""
Write-Host "Verify with:"
Write-Host "  Get-ScheduledTask -TaskName HanaMonitor-* | Format-Table TaskName, State, NextRunTime"
Write-Host ""
Write-Host "Run them now (without rebooting):"
Write-Host "  Start-ScheduledTask -TaskName $appTaskName"
Write-Host "  Start-ScheduledTask -TaskName $cleanupTaskName"
Write-Host ""
Write-Host "Uninstall:"
Write-Host "  Unregister-ScheduledTask -TaskName $appTaskName, $cleanupTaskName -Confirm:`$false"
