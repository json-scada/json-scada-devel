@ECHO OFF
setlocal
set JSPATH=c:\json-scada
set TMPPATH=%JSPATH%\tmp
set MONGOBIN=%JSPATH%\platform-windows\mongodb-runtime\bin
set JAVAPATH=%JSPATH%\platform-windows\jdk-runtime\bin
set TARPATH=%JSPATH%\platform-windows
set SVGPATH=%JSPATH%\svg
set mongoConnectionString=mongodb://127.0.0.1/json_scada?tls=false&directConnection=true
set database=json_scada
set tlsCaPemFile=
set tlsClientPemFile=
set tlsClientKeyFile=
set tlsClientPfxFile=
set tlsClientKeyPassword=
set tlsAllowInvalidHostnames=true
set tlsAllowChainErrors=true
set tlsInsecure=false

cd /d %JSPATH%\platform-windows\

if [%1]==[] ( SET "OUTPUTFILE=jsproject.zip" ) ELSE ( SET "OUTPUTFILE=%1" )

for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json mongoConnectionString') do set "mongoConnectionString=%%~a"
for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json mongoDatabaseName') do set "database=%%~a"

rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsCaPemFile') do set "tlsCaPemFile=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsClientPemFile') do set "tlsClientPemFile=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsClientKeyFile') do set "tlsClientKeyFile=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsClientPfxFile') do set "tlsClientPfxFile=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsClientKeyPassword') do set "tlsClientKeyPassword=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsAllowInvalidHostnames') do set "tlsAllowInvalidHostnames=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsAllowChainErrors') do set "tlsAllowChainErrors=%%~a"
rem for /f "tokens=* delims=" %%a in ('jsonextractor.bat ..\conf\json-scada.json tlsInsecure') do set "tlsInsecure=%%~a"
rem set TLSFLAGS=--sslCAFile=%tlsCaPemFile% --sslPEMKeyFile=%tlsClientPemFile% --sslPEMKeyPassword=%tlsClientKeyPassword% --sslAllowInvalidHostnames=%tlsAllowInvalidHostnames% --sslAllowInvalidCertificates=%tlsAllowChainErrors%
rem echo "%TLSFLAGS%"

if not exist "%TMPPATH%" mkdir "%TMPPATH%"
set "STAGE=%TMPPATH%\project-%RANDOM%-%RANDOM%"
mkdir "%STAGE%" || exit /b 1
mkdir "%STAGE%\files" || goto failed
for %%C in (realtimeData processInstances protocolDriverInstances protocolConnections users roles) do (
  "%MONGOBIN%\mongoexport.exe" --uri "%mongoConnectionString%" --db "%database%" --collection %%C --out "%STAGE%\files\%%C.json" || goto failed
)
rem Preserve register BSON types. Runtime and issue collections stay out.
for %%C in (alarmPhilosophies alarmDefinitions alarmDefinitionRevisions) do (
  "%MONGOBIN%\mongoexport.exe" --uri "%mongoConnectionString%" --db "%database%" --collection %%C --jsonFormat=canonical --out "%STAGE%\files\%%C.json" || goto failed
)

if exist "%SVGPATH%\*.svg" (
  copy "%SVGPATH%\*.svg" "%STAGE%\files\" >nul || goto failed
)
if exist "%SVGPATH%\screen_list.js" (
  copy "%SVGPATH%\screen_list.js" "%STAGE%\files\" >nul || goto failed
)
"%JAVAPATH%\jar" -cfM "%STAGE%\project.zip" -C "%STAGE%\files" . || goto failed
move /y "%STAGE%\project.zip" "%TMPPATH%\%OUTPUTFILE%" || goto failed
rmdir /s /q "%STAGE%"
exit /b 0

:failed
cd /d "%JSPATH%\platform-windows"
rmdir /s /q "%STAGE%"
exit /b 1
