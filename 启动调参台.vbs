Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
curDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = curDir
shell.Run "cmd /c .\node_modules\.bin\electron.cmd .", 0, False
