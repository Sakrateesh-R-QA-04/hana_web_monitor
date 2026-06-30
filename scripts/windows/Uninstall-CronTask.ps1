<#
.SYNOPSIS
    Removes the Hana Web Monitor scheduled tasks installed by
    Install-CronTask.ps1.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\windows\Uninstall-CronTask.ps1
#>

$tasks = @('HanaMonitor-App', 'HanaMonitor-Cleanup')

foreach ($t in $tasks) {
    if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $t -Confirm:$false
        Write-Host "✓ Removed: $t"
    } else {
        Write-Host "○ Not present: $t"
    }
}
