!include "FileFunc.nsh"
!include "LogicLib.nsh"

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\resources\postgresql-runtime\bin\pg_ctl.exe" status --pgdata "$APPDATA\peso-beneficiary-records-system\postgres-data"' $0
    ${if} $0 == 0
      ExecWait '"$INSTDIR\resources\postgresql-runtime\bin\pg_ctl.exe" stop --pgdata "$APPDATA\peso-beneficiary-records-system\postgres-data" --mode fast --wait --timeout 30' $0
      ${if} $0 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "The local PostgreSQL server could not be stopped. Its data will be left in place."
        Goto uninstallDataChoiceDone
      ${endif}
    ${endif}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "Uninstalling can permanently delete this computer's local PostgreSQL database and beneficiary records. Before deleting, confirm that you have an authorized, verified backup. Delete the local data now?" IDYES deleteLocalData IDNO keepLocalData
    deleteLocalData:
      RMDir /r "$APPDATA\peso-beneficiary-records-system"
      Goto uninstallDataChoiceDone
    keepLocalData:
    uninstallDataChoiceDone:
  ${endIf}
!macroend
