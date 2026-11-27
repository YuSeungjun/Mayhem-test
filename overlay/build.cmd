@echo off
setlocal
set "fx=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319"
set "sdk=%LOCALAPPDATA%\MayhemBoard\build\10.0.19041.1"
set "meta=%sdk%\ref\netstandard2.0"
if not exist "%meta%\Windows.Foundation.UniversalApiContract.winmd" (
 powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $d=$env:sdk; [IO.Directory]::CreateDirectory($d) | Out-Null; $z=Join-Path $d 'contracts.zip'; Invoke-WebRequest -UseBasicParsing -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.contracts/10.0.19041.1/microsoft.windows.sdk.contracts.10.0.19041.1.nupkg' -OutFile $z; Expand-Archive -Force -LiteralPath $z -DestinationPath $d"
 if errorlevel 1 exit /b 1
)
set "output=%~dp0MayhemOverlay.exe"
if not "%~1"=="" set "output=%~f1"
"%fx%\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /out:"%output%" ^
 /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:"%ProgramFiles(x86)%\Windows Kits\10\UnionMetadata\Facade\Windows.winmd" ^
 /r:"%fx%\System.Runtime.dll" /r:"%fx%\System.Runtime.WindowsRuntime.dll" /r:"%fx%\System.Runtime.InteropServices.WindowsRuntime.dll" ^
 /r:"%meta%\Windows.Foundation.FoundationContract.winmd" /r:"%meta%\Windows.Foundation.UniversalApiContract.winmd" "%~dp0MayhemOverlay.cs" "%~dp0ShopOverlay.cs"
exit /b %errorlevel%
