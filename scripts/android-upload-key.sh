#!/usr/bin/env bash
# Make the Google Play upload key, once. Run it yourself, in Git Bash:
#
#   bash scripts/android-upload-key.sh
#
# It asks you for a password (twice). Choose a long one and keep it in your
# password manager: with the key file and this password, anyone can sign an
# update. Without them, you can still ask Google to reset the upload key, as
# long as Play App Signing is on (it is, by default, for new apps).
#
# The key is written OUTSIDE this repository, to ~/figbolt-keys/. Never commit
# it. Then add two GitHub secrets (repository Settings > Secrets and variables
# > Actions > New repository secret):
#   ANDROID_UPLOAD_KEYSTORE_BASE64  = the contents of upload.p12.base64.txt
#   ANDROID_UPLOAD_STORE_PASSWORD   = the password you chose
# Only needs openssl, which comes with Git for Windows. No Java needed.
set -euo pipefail
export MSYS_NO_PATHCONV=1

DIR="$HOME/figbolt-keys"
mkdir -p "$DIR"
chmod 700 "$DIR" 2>/dev/null || true
if [ -e "$DIR/upload.p12" ]; then
  echo "An upload key already exists at $DIR/upload.p12. Not overwriting it."
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# A 4096-bit RSA key and a certificate valid for about 27 years (Google Play
# requires the certificate to outlive 22 October 2033).
openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 -nodes \
  -subj "/CN=Figbolt upload key/O=Figbolt" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null

echo "Choose a password for the upload key (you will be asked twice):"
openssl pkcs12 -export -name upload -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -out "$DIR/upload.p12"

base64 -w0 "$DIR/upload.p12" > "$DIR/upload.p12.base64.txt" 2>/dev/null || base64 "$DIR/upload.p12" | tr -d '\n' > "$DIR/upload.p12.base64.txt"

echo
echo "Done. Upload key: $DIR/upload.p12"
echo "Back it up somewhere safe (not in the repository)."
echo
echo "Now add the two GitHub secrets:"
echo "  ANDROID_UPLOAD_KEYSTORE_BASE64  -> paste the whole contents of $DIR/upload.p12.base64.txt"
echo "  ANDROID_UPLOAD_STORE_PASSWORD   -> the password you just chose"
echo "Then delete $DIR/upload.p12.base64.txt."
