#!/usr/bin/env python3
"""Publish crates.io workspace packages in dependency order.

After publishing each crate, the script:
  1. Verifies the version is visible on crates.io (via verify-crate-published.sh).
  2. Records the published name@version pairs so the caller can attach them
     to release notes.

The script writes two GitHub Actions outputs when it exits:
  published  — comma-separated list of name@version that were published.
  failed     — the name@version that failed (only on error).
"""

import json
import os
import subprocess
from graphlib import TopologicalSorter


def cargo_metadata() -> dict:
    return json.loads(subprocess.check_output(
        ["cargo", "metadata", "--no-deps", "--format-version", "1"], text=True
    ))


def write_github_output(key: str, value: str) -> None:
    output_file = os.environ.get("GITHUB_OUTPUT")
    if output_file:
        with open(output_file, "a") as fh:
            print(f"{key}={value}", file=fh)


metadata = cargo_metadata()
members = set(metadata["workspace_members"])
packages = {
    package["name"]: package for package in metadata["packages"]
    if package["id"] in members
    and (package["publish"] is None or "crates-io" in package["publish"])
}
dependencies = {
    name: sorted({
        dependency["name"] for dependency in package["dependencies"]
        if dependency.get("path") and dependency["name"] in packages
        and (dependency["kind"] != "dev" or dependency["req"] != "*")
    })
    for name, package in sorted(packages.items())
}
order = list(TopologicalSorter(dependencies).static_order())
if not order:
    raise SystemExit("No publishable workspace crates")

published: list[str] = []

for name in order:
    version = packages[name]["version"]
    label = f"{name}@{version}"

    publish = subprocess.run(
        ["cargo", "publish", "--all-features", "-p", name],
        env={**os.environ, "CARGO_REGISTRY_TOKEN": os.environ.get("CARGO_REGISTRY_TOKEN", "")},
    )

    verify = subprocess.run(["bash", "scripts/verify-crate-published.sh", name])

    if publish.returncode or verify.returncode:
        write_github_output("published", ", ".join(published))
        write_github_output("failed", label)
        raise SystemExit(f"Publication or registry verification failed for {label}")

    published.append(label)
    print(f"Published and verified: {label}")

write_github_output("published", ", ".join(published))
print(f"All crates published successfully: {', '.join(published)}")
