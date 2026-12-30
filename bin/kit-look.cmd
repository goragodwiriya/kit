@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
if not defined KIT_NODE set KIT_NODE=node
"%KIT_NODE%" "%~dp0..\browser\look.mjs" %*
