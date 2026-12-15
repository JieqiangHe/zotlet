@echo off
rem Windows: double-click this file to start zotlet with the Java on this computer (11 or newer).
rem The window shows the server output and stays open (pause) when zotlet stops or something fails.
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title zotlet

rem Find a Java that works: JAVA_HOME, PATH, then the usual install locations.
set "JAVA="
call :try "%JAVA_HOME%\bin\java.exe"
if not defined JAVA (
  for /f "delims=" %%i in ('where java 2^>nul') do if not defined JAVA call :try "%%i"
)
if not defined JAVA if exist "%ProgramFiles%\Eclipse Adoptium" (
  for /d %%d in ("%ProgramFiles%\Eclipse Adoptium\*") do if not defined JAVA call :try "%%d\bin\java.exe"
)
if not defined JAVA if exist "%ProgramFiles%\Java" (
  for /d %%d in ("%ProgramFiles%\Java\*") do if not defined JAVA call :try "%%d\bin\java.exe"
)
if not defined JAVA if exist "%ProgramFiles%" (
  for /d %%d in ("%ProgramFiles%\Microsoft\jdk-*") do if not defined JAVA call :try "%%d\bin\java.exe"
)
if not defined JAVA if exist "%USERPROFILE%\scoop\apps" (
  for /d %%d in ("%USERPROFILE%\scoop\apps\openjdk*") do if not defined JAVA call :try "%%d\current\bin\java.exe"
)
if not defined JAVA if exist "%USERPROFILE%\micromamba\envs" (
  for /d %%d in ("%USERPROFILE%\micromamba\envs\*") do if not defined JAVA call :try "%%d\Library\bin\java.exe"
)

if not defined JAVA (
  echo zotlet needs Java 11 or newer, but no working "java" was found.
  echo Install a JDK ^(for example from https://adoptium.net^), or set JAVA_HOME, then start this file again.
  pause
  exit /b 1
)
if not exist "lib\zotlet.jar" (
  echo lib\zotlet.jar is missing. Unzip the whole zotlet folder first, or build it with: sh scripts\build-java.sh
  pause
  exit /b 1
)
"%JAVA%" -cp lib\zotlet.jar zotlet.Main help >nul 2>&1
if errorlevel 1 (
  echo zotlet needs Java 11 or newer; this one does not run it:
  "%JAVA%" -version
  pause
  exit /b 1
)

echo Starting zotlet with %JAVA%
"%JAVA%" -jar "lib\zotlet.jar" web --open %*
set "status=%errorlevel%"
echo.
echo zotlet has stopped.
pause
exit /b %status%

:try
if defined JAVA goto :eof
if not exist "%~1" goto :eof
"%~1" -version >nul 2>&1
if errorlevel 1 goto :eof
set "JAVA=%~1"
goto :eof
