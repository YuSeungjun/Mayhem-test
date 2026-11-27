#define AppName "아수라장 오버레이"
#define ShortcutName "짭줴줴야"
[Setup]
AppId={{7727D8A2-53B0-4EA2-8990-A83FCE871B97}
AppName={#AppName}
AppVersion={#AppRelease}
VersionInfoVersion={#AppRelease}.0
DefaultDirName={localappdata}\Programs\MayhemBoard
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
ShowLanguageDialog=no
WizardStyle=modern
SetupIconFile=mayhem.ico
WizardSmallImageFile=gg-wizard.png
WizardImageFile=gg-wizard-panel.png
UninstallDisplayIcon={app}\installer\mayhem.ico
Compression=lzma2/fast
SolidCompression=yes
RestartApplications=no

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"

[Files]
#include AppFiles
; Keep the installed download page usable without a compiler or a connection to the sender.
Source: "{srcexe}"; DestDir: "{app}\release"; DestName: "Mayhem-Setup.exe"; Flags: external ignoreversion; Check: CopyInstaller

[InstallDelete]
Type: files; Name: "{group}\{#AppName}.lnk"
Type: files; Name: "{userdesktop}\아수라장 티어표.lnk"

[Icons]
Name: "{group}\{#ShortcutName}"; Filename: "{app}\아수라장 열기.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\installer\mayhem.ico"; Flags: runminimized
Name: "{userdesktop}\{#ShortcutName}"; Filename: "{app}\아수라장 열기.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\installer\mayhem.ico"; Comment: "아수라장 티어표 열기"; Flags: runminimized

[Run]
Filename: "{app}\node.exe"; Parameters: "server.mjs --open"; WorkingDir: "{app}"; Description: "아수라장 티어표 열기"; Flags: postinstall nowait runhidden skipifsilent; Check: not IsAppUpdate
Filename: "{app}\node.exe"; Parameters: "server.mjs --open"; WorkingDir: "{app}"; Flags: nowait runhidden; Check: IsAppUpdate

[Code]
function IsAppUpdate: Boolean;
begin
  Result := StrToIntDef(ExpandConstant('{param:MAYHEMPARENT|0}'), 0) > 0;
end;

function OpenProcess(Access: Cardinal; InheritHandle: Boolean; ProcessId: Cardinal): THandle;
  external 'OpenProcess@kernel32.dll stdcall';
function WaitForSingleObject(Handle: THandle; Milliseconds: Cardinal): Cardinal;
  external 'WaitForSingleObject@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Parent: THandle;
begin
  Result := '';
  if not IsAppUpdate then Exit;
  Parent := OpenProcess($00100000, False, StrToInt(ExpandConstant('{param:MAYHEMPARENT|0}')));
  if Parent = 0 then Exit;
  try
    if WaitForSingleObject(Parent, 30000) <> 0 then
      Result := '아수라장이 아직 실행 중이에요. 종료한 뒤 다시 시도해 주세요.';
  finally
    CloseHandle(Parent);
  end;
end;

function CopyInstaller: Boolean;
begin
  Result := CompareText(ExpandConstant('{srcexe}'), ExpandConstant('{app}\release\Mayhem-Setup.exe')) <> 0;
end;
