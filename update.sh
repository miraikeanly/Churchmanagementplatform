#!/bin/bash
set -e

# Navigate to the script's directory
cd "$(dirname "$0")"

echo "========================================="
echo " Pushing Updates to GBI Jeltim GitHub Repo"
echo "========================================="

echo "Building GBI Jeltim Website..."
if ! npm run build; then
    echo "[ERROR] Build failed! Aborting."
    exit 1
fi

echo ""
echo "Syncing Capacitor to Android project..."
if ! npx cap sync android; then
    echo "[ERROR] Capacitor sync failed! Aborting."
    exit 1
fi

echo ""
read -r -p "Enter commit message (default: Update website): " COMMIT_MSG
if [ -z "$COMMIT_MSG" ]; then
    COMMIT_MSG="Update website"
fi

echo ""
echo "Staging all changes..."
git add -A

echo "Committing with message: \"$COMMIT_MSG\""
# Allow commit to exit cleanly if there is nothing to commit
git commit -m "$COMMIT_MSG" || echo "No changes to commit."

echo ""
echo "Pushing to GitHub (origin main)..."
if git push origin main; then
    echo ""
    echo "[SUCCESS] Project successfully updated on GitHub!"
else
    echo ""
    echo "[ERROR] Failed to push to GitHub."
    exit 1
fi
