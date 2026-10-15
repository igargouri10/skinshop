ARG NODE_IMAGE=node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c
ARG SDK_IMAGE=mcr.microsoft.com/dotnet/sdk:10.0.401-noble@sha256:e70cdb7f80b0348f5cb85f19a8f670fca061f033d57eed12fa003d58b0e06317
ARG RUNTIME_IMAGE=mcr.microsoft.com/dotnet/aspnet:10.0.13-noble@sha256:d5633778c754e89a386882eddf8dbee6942447a8a4b8267c19cf1e1158d0b0ac
FROM ${NODE_IMAGE} AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web/ web/
RUN npm run build:web

FROM ${SDK_IMAGE} AS build
WORKDIR /build
COPY global.json NuGet.Config ./
COPY src/SkinShop.Domain/SkinShop.Domain.csproj src/SkinShop.Domain/
COPY src/SkinShop.Api/SkinShop.Api.csproj src/SkinShop.Api/packages.lock.json src/SkinShop.Api/
RUN dotnet restore src/SkinShop.Api --configfile NuGet.Config --locked-mode
COPY src/ src/
COPY database/002_admin_runtime.sql database/003_account_mail_leases.sql database/
COPY --from=web /build/src/SkinShop.Api/wwwroot/ src/SkinShop.Api/wwwroot/
RUN dotnet publish src/SkinShop.Api -c Release --no-restore --no-self-contained -o /release /p:UseAppHost=false

FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
COPY --from=build /release/ ./
RUN mkdir -p /var/lib/skinshop/keys && chown -R app:app /var/lib/skinshop
ENV ASPNETCORE_ENVIRONMENT=Staging ASPNETCORE_HTTP_PORTS=8080 SkinShop__DataProtectionPath=/var/lib/skinshop/keys
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["dotnet", "SkinShop.Api.dll", "--healthcheck"]
ENTRYPOINT ["dotnet", "SkinShop.Api.dll"]
