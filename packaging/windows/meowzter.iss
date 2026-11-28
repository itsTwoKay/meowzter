; Meowzter for Windows — the setup program (Inno Setup 6). The release build makes it with:
;   iscc /DAppVersion=0.33.0 /DBinDir=..\..\target\release packaging\windows\meowzter.iss
; and it comes out as dist\meowzter-setup-windows-x64.exe.
;
; Installs for just you (no admin rights, in your own Programs folder) unless you choose everyone on
; this PC. The in-app updater runs this same file silently: /SILENT /relaunch=1 keeps your earlier
; choices and opens Meowzter again when it's done.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef BinDir
  #define BinDir "..\..\target\release"
#endif

[Setup]
AppId={{6F3C2B8E-4D1A-4E7B-9C55-3A0E8B7D2F41}
AppName=Meowzter
AppVersion={#AppVersion}
AppVerName=Meowzter {#AppVersion}
AppPublisher=itsTwoKay
AppPublisherURL=https://github.com/itsTwoKay/meowzter
AppSupportURL=https://github.com/itsTwoKay/meowzter/issues
AppUpdatesURL=https://github.com/itsTwoKay/meowzter/releases
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\Meowzter
DefaultGroupName=Meowzter
AllowNoIcons=yes
DisableProgramGroupPage=no
DisableDirPage=no
DisableWelcomePage=no
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog commandline
UsePreviousPrivileges=yes
UsePreviousAppDir=yes
UsePreviousGroup=yes
UsePreviousTasks=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\..\dist
OutputBaseFilename=meowzter-setup-windows-x64
SetupIconFile=meowzter.ico
UninstallDisplayIcon={app}\Meowzter.exe
UninstallDisplayName=Meowzter
WizardStyle=modern
WizardImageFile=wizard.bmp,wizard@2x.bmp
WizardSmallImageFile=small.bmp,small@2x.bmp
WizardImageStretch=no
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no
ChangesAssociations=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel2=This puts Meowzter {#AppVersion} on your computer.%n%nYour music stays where it is.
FinishedLabel=Meowzter is installed. You can open it from the Start menu.

[Tasks]
Name: "desktopicon"; Description: "Add a desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "browsericon"; Description: "Add ""Meowzter in your browser"" to the Start menu"; GroupDescription: "Shortcuts:"; Flags: unchecked
Name: "startup"; Description: "Open Meowzter when I sign in to Windows"; GroupDescription: "Starting:"; Flags: unchecked
Name: "firewall"; Description: "Let friends connect to this PC (adds a Windows Firewall rule)"; GroupDescription: "Friends:"; Check: IsAdminInstallMode

[Files]
Source: "{#BinDir}\cdshelf-desktop.exe"; DestDir: "{app}"; DestName: "Meowzter.exe"; Flags: ignoreversion
Source: "{#BinDir}\cdshelf.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "meowzter.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Meowzter"; Filename: "{app}\Meowzter.exe"; WorkingDir: "{app}"; IconFilename: "{app}\meowzter.ico"
Name: "{group}\Meowzter in your browser"; Filename: "{app}\cdshelf.exe"; WorkingDir: "{app}"; IconFilename: "{app}\meowzter.ico"; Tasks: browsericon
Name: "{group}\Uninstall Meowzter"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Meowzter"; Filename: "{app}\Meowzter.exe"; WorkingDir: "{app}"; IconFilename: "{app}\meowzter.ico"; Tasks: desktopicon
Name: "{userstartup}\Meowzter"; Filename: "{app}\Meowzter.exe"; WorkingDir: "{app}"; IconFilename: "{app}\meowzter.ico"; Tasks: startup

[Run]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Meowzter"""; Flags: runhidden; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Meowzter"" dir=in action=allow program=""{app}\Meowzter.exe"" enable=yes"; Flags: runhidden; Tasks: firewall
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Meowzter"" dir=in action=allow program=""{app}\cdshelf.exe"" enable=yes"; Flags: runhidden; Tasks: firewall
Filename: "{app}\Meowzter.exe"; Description: "Open Meowzter now"; Flags: nowait postinstall skipifsilent
; an update from inside the app: open it again once the new files are in
Filename: "{app}\Meowzter.exe"; Flags: nowait; Check: Relaunch

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Meowzter"""; Flags: runhidden; RunOnceId: "fw"; Check: IsAdminInstallMode

[Code]
function Relaunch: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:relaunch|0}') = '1');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Data: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    { the cdshelf:// party links the app registers for itself }
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Classes\cdshelf');
    Data := ExpandConstant('{userappdata}\CDShelf');
    if (not UninstallSilent) and DirExists(Data) then
      if MsgBox('Also delete your Meowzter settings, playlists and library database?' + #13#10 + #13#10 +
                'Your music files are not touched either way. Choose No to keep everything for next time.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(Data, True, True, True);
  end;
end;
