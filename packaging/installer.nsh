; "Open as a project in Kit" in the menu of a folder, and on the empty part of an open one
!macro customInstall
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit" "" "เปิดเป็นโปรเจ็คใน Kit"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit" "Icon" "$INSTDIR\Kit.exe"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\Kit\command" "" '"$INSTDIR\Kit.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit" "" "เปิดเป็นโปรเจ็คใน Kit"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit" "Icon" "$INSTDIR\Kit.exe"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\Kit\command" "" '"$INSTDIR\Kit.exe" "%V"'
!macroend
!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Kit"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Kit"
!macroend
