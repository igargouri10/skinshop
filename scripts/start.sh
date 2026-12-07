#!/usr/bin/env bash
# macOS/Linux equivalent of start.ps1.
set -euo pipefail
PORT="${1:-5080}"
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"
"$PROJECT_ROOT/scripts/setup-local.sh"
S="$PROJECT_ROOT/.tooling/local-development.json"
get() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(s[process.argv[2]]))' "$S" "$1"; }
export ConnectionStrings__SkinShop="Host=127.0.0.1;Port=$(get databasePort);Database=$(get databaseName);Username=$(get databaseUser);Password=$(get databasePassword)"
export SkinShop__AdminEmail="$(get adminEmail)"
export SkinShop__AdminPassword="$(get adminPassword)"
export SkinShop__DataProtectionPath="$PROJECT_ROOT/.tooling/data-protection-keys"
export SkinShop__AccountMailMode=local
export SkinShop__AccountMailDirectory="$PROJECT_ROOT/.tooling/account-mail"
export SkinShop__PublicBaseUrl="http://127.0.0.1:$PORT"
if [ -x "$PROJECT_ROOT/.tooling/dotnet/dotnet" ]; then SDK="$PROJECT_ROOT/.tooling/dotnet/dotnet"; else SDK="$(command -v dotnet)"; fi
export DOTNET_ROOT="$PROJECT_ROOT/.tooling/dotnet"
export DOTNET_CLI_HOME="$PROJECT_ROOT/.tooling/cli-home"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=false
export ASPNETCORE_ENVIRONMENT=Development
npm run build:web || { echo 'Web build failed. Run npm ci --ignore-scripts first.' >&2; exit 1; }
"$SDK" restore src/SkinShop.Api --configfile NuGet.Config --locked-mode
"$SDK" build src/SkinShop.Api --no-restore
echo "Storefront: http://127.0.0.1:$PORT/   Administration: http://127.0.0.1:$PORT/admin/"
exec "$SDK" run --project src/SkinShop.Api --no-build --no-restore --urls "http://127.0.0.1:$PORT"
