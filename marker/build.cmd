@echo off
rem Builds public\BroSpeakMarker.exe with the compiler that ships with Windows
cd /d "%~dp0"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /optimize+ /target:winexe /platform:anycpu /win32manifest:app.manifest /win32icon:marker.ico /out:..\public\BroSpeakMarker.exe /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll Marker.cs
