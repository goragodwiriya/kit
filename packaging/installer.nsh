; "Open as a project in Kit" in the menu of a folder, and on the empty part of an open one, in the language of Windows
!macro customInstall
  StrCpy $R1 "Open as a project in Kit"
  System::Call 'kernel32::GetUserDefaultUILanguage() i .R0'
  ${If} $R0 == 1054
    StrCpy $R1 "เปิดเป็นโปรเจ็คใน Kit"
  ${EndIf}
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit" "" "$R1"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit" "Icon" "$INSTDIR\Kit.exe"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit\command" "" '"$INSTDIR\Kit.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit" "" "$R1"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit" "Icon" "$INSTDIR\Kit.exe"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit\command" "" '"$INSTDIR\Kit.exe" "%V"'
!macroend
!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Kit"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Kit"
!macroend
