#!/bin/sh
# vicrew installer. Safe to re-run (updates, then re-runs the guided setup).
#
#   gh api repos/viiducc/vicrew/contents/install.sh --jq .content | base64 -d | sh     (while private)
#   curl -fsSL https://raw.githubusercontent.com/viiducc/vicrew/main/install.sh | sh   (once public)
#
# Env: VICREW_APP (install dir), VICREW_SLUG (owner/name), VICREW_SKIP_SETUP=1 (do not start setup).
set -eu

say() { printf '%s\n' "$*"; }
fail() { say "vicrew: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "needs $1 — $2"; }

case "$(uname -s)" in
  Darwin | Linux) ;;
  *) fail "this installer supports macOS and Linux" ;;
esac

APP=${VICREW_APP:-$HOME/.vicrew/app}
SLUG=${VICREW_SLUG:-viiducc/vicrew}
BIN="$HOME/.local/bin"

need git "install git first (macOS: xcode-select --install)"
need curl "install curl first"
need gh "install the GitHub CLI (macOS: brew install gh, Linux: https://github.com/cli/cli/blob/trunk/docs/install_linux.md) and run: gh auth login"

if ! command -v bun >/dev/null 2>&1; then
  [ "$(uname -s)" = Darwin ] || need unzip "the Bun installer uses it (Debian/Ubuntu: sudo apt install unzip)"
  say "Installing Bun..."
  curl -fsSL https://bun.sh/install | bash
  PATH="$HOME/.bun/bin:$PATH"
  export PATH
fi
command -v bun >/dev/null 2>&1 || fail "Bun install failed; install it from https://bun.sh and re-run"
BUN=$(command -v bun)

if [ -d "$APP/.git" ]; then
  say "Updating vicrew in $APP..."
  git -C "$APP" pull --ff-only
elif [ -e "$APP/src/cli.ts" ]; then
  say "Using existing files in $APP"
else
  say "Downloading vicrew to $APP..."
  mkdir -p "$(dirname "$APP")"
  if gh auth status >/dev/null 2>&1; then
    gh repo clone "$SLUG" "$APP" -- --depth 1
  else
    git clone --depth 1 "https://github.com/$SLUG.git" "$APP"
  fi
fi

say "Installing dependencies..."
(cd "$APP" && "$BUN" install --frozen-lockfile)

mkdir -p "$BIN"
cat > "$BIN/vicrew" <<SHIM
#!/bin/sh
exec "$BUN" "$APP/src/cli.ts" "\$@"
SHIM
chmod +x "$BIN/vicrew"

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) say "Add this to your shell profile so 'vicrew' is found:  export PATH=\"$BIN:\$PATH\"" ;;
esac

if [ "${VICREW_SKIP_SETUP:-}" = 1 ]; then
  say "vicrew installed. Run: vicrew setup"
  exit 0
fi
say "Starting guided setup..."
if [ -r /dev/tty ]; then exec "$BIN/vicrew" setup < /dev/tty; else exec "$BIN/vicrew" setup; fi
