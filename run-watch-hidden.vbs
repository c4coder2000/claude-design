' run-watch-hidden.vbs
' Launches watch.js with no visible console window and logs its output
' to watch.log in this same folder. Used by the "ReelExportWatcher"
' Task Scheduler task to auto-start the watcher at logon.

Set objShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
objShell.CurrentDirectory = scriptDir
objShell.Run "cmd /c node watch.js >> watch.log 2>&1", 0, False
