#!/usr/bin/env bash
# Run from a clean release checkout as root. Never starts the service.
set -euo pipefail
umask 022
[[ $EUID = 0 && -f ops/aisociety-join.service && -f pnpm-lock.yaml ]]
base=/opt/aisociety-join
if ! id aisociety &>/dev/null; then
 useradd --system --user-group --home-dir /var/lib/aisociety-join --shell /usr/sbin/nologin aisociety
fi
[[ "$(getent passwd aisociety | cut -d: -f6)" = /var/lib/aisociety-join ]]
install -d -m 755 "$base" "$base/releases"
install -d -o aisociety -g aisociety -m 700 /var/lib/aisociety-join
install -d -o root -g aisociety -m 750 /etc/aisociety-join
dest=$(mktemp -d "$base/releases/release-XXXXXXXX")
install -d "$dest/apps"
cp -R apps/rotator apps/shared.ts "$dest/apps/"
cp package.json pnpm-lock.yaml tsconfig.json "$dest/"
install -m 644 ops/aisociety-join.service /etc/systemd/system/aisociety-join.service
install -m 755 ops/console.sh "$base/console"
chown -R aisociety:aisociety "$dest"
(
cd "$dest"
runuser -u aisociety -- bash -se <<'INSTALL'
export HOME="$PWD/.install"
mkdir -p "$HOME/pnpm"
curl -fsSL --retry 3 https://registry.npmjs.org/pnpm/-/pnpm-10.28.2.tgz -o "$HOME/pnpm.tgz"
test "$(openssl dgst -sha512 -binary "$HOME/pnpm.tgz" | openssl base64 -A)" = "QYcvA3rSL3NI47Heu69+hnz9RI8nJtnPdMCPGVB8MdLI56EVJbmD/rwt9kC1Q43uYCPrsfhO1DzC1lTSvDJiZA=="
tar -xzf "$HOME/pnpm.tgz" -C "$HOME/pnpm" --strip-components=1
node "$HOME/pnpm/bin/pnpm.cjs" install --prod --ignore-scripts --frozen-lockfile --network-concurrency=4
node --import tsx apps/rotator/main.ts help
INSTALL
)
chown -R root:root "$dest"
chmod 755 "$dest"
chmod -R a+rX "$dest/apps"
chmod 644 "$dest/package.json" "$dest/tsconfig.json" "$dest/pnpm-lock.yaml"
(cd "$dest" && runuser -u aisociety -- /usr/bin/node --import tsx apps/rotator/main.ts help)
ln -s "$dest" "$base/next-$$"
mv -Tf "$base/next-$$" "$base/current"
systemctl daemon-reload
systemd-analyze verify aisociety-join.service
echo "Installed $dest. No service started or restarted."
