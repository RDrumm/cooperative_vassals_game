"""Fails when CI could run outside code that is not pinned to an exact version (#209).

Usage: check_action_pins.py <repository root>   (run it through check_action_pins.sh)

Checked: every .yml/.yaml file in .github/workflows/, every action.yml/action.yaml git knows about (tracked, or
untracked and not ignored), and every file a local `./` reference points at. In them, every mapping key `uses`
(wherever it is, in any letter case) must be one unquoted line, `uses: <value>`, where <value> is one of:
  owner/repo[/path]@<40 lowercase hex digits>   followed by `# vX.Y.Z`
  ./path                                        a folder with an action.yml, or a .yml file, in this repository
  docker://image@sha256:<64 lowercase hex digits>
In an action file, `runs.image` must be a digest-pinned docker:// image or a Dockerfile that exists beside it.
A file that cannot be read as YAML fails, and so does a repository with no workflow.

Not checked: whether the version comment matches the commit (that needs the network), what a pinned action or a
Dockerfile downloads, `container:` and `services:` images, programs fetched by scripts, and a job overwriting a
local `./` action while it runs (for example a checkout of another repository into that folder).

To update a pin: take the SHA from the action's own repository with
`gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`, write `<tag>` as the full version after it, and have the
reviewer run the same command and compare.
"""

import os
import posixpath
import re
import subprocess
import sys

try:
    import yaml
except ImportError:
    sys.exit("check_action_pins: PyYAML is missing; run bash tools/lint/ensure.sh")

REMOTE = re.compile(r"[\w.-]+/[\w.-]+(/[\w./-]+)?@[0-9a-f]{40}", re.ASCII)
DOCKER = re.compile(r"docker://[^@\s]+@sha256:[0-9a-f]{64}", re.ASCII)
ACTION_NAMES = ("action.yml", "action.yaml")


def pairs(node, seen):
    """Yields every (key, value) node pair below node, each shared (aliased) node once."""
    if id(node) in seen:
        return
    seen.add(id(node))
    if isinstance(node, yaml.MappingNode):
        for key, value in node.value:
            yield key, value
            yield from pairs(key, seen)
            yield from pairs(value, seen)
    elif isinstance(node, yaml.SequenceNode):
        for item in node.value:
            yield from pairs(item, seen)


def children(node, name):
    """The values of every key `name` of a mapping node; a repeated key gives several."""
    if not isinstance(node, yaml.MappingNode):
        return []
    return [value for key, value in node.value if isinstance(key, yaml.ScalarNode) and key.value.lower() == name]


def line_of(text, node):
    """The 1-based line number of a node and that line's text."""
    start = text.rfind("\n", 0, node.start_mark.index) + 1
    end = text.find("\n", start)
    return text.count("\n", 0, start) + 1, text[start : len(text) if end < 0 else end].rstrip("\r")


def local_target(root, value):
    """The files a `./` reference runs, as repository paths; empty when there is none inside the repository."""
    path = posixpath.normpath(value)
    if ".." in value.split("/") or "\\" in value or path.startswith("/"):
        return []
    if path.endswith((".yml", ".yaml")):
        candidates = [path]
    else:
        candidates = [posixpath.normpath(posixpath.join(path, name)) for name in ACTION_NAMES]
    return [file for file in candidates if os.path.isfile(os.path.join(root, file))]


def check_file(root, name, errors):
    """Checks one file; appends to errors and returns the local files it refers to."""
    targets = []
    try:
        with open(os.path.join(root, name), encoding="utf-8-sig", newline="") as handle:
            text = handle.read()
        documents = list(yaml.compose_all(text, Loader=yaml.SafeLoader))
    except (OSError, UnicodeError, yaml.YAMLError, RecursionError) as error:
        errors.append(f"{name}: cannot read it: {' '.join(str(error).split())}")
        return targets
    seen = set()
    for document in documents:
        for key, value in pairs(document, seen):
            if not isinstance(key, yaml.ScalarNode) or key.value.lower() != "uses":
                continue
            number, line = line_of(text, key)
            where = f"{name}:{number}"
            plain = None
            if isinstance(value, yaml.ScalarNode):
                plain = re.fullmatch(rf" *(?:- +)?uses: +{re.escape(value.value)}( +#.*)? *", line)
            if plain is None:
                errors.append(f"{where}: write it as one unquoted line, `uses: <value>`: {line.strip()}")
                continue
            ref = value.value
            if ref.startswith("./"):
                found = local_target(root, ref)
                if not found:
                    errors.append(f"{where}: no action or workflow in this repository at {ref}")
                targets += found
            elif ref.startswith("docker://"):
                if not DOCKER.fullmatch(ref):
                    errors.append(f"{where}: the image is not pinned by @sha256: digest: {ref}")
            elif not REMOTE.fullmatch(ref):
                errors.append(f"{where}: not pinned to a full 40-character commit SHA: {ref}")
            elif not re.fullmatch(r" +# v\d+\.\d+\.\d+ *", plain.group(1) or ""):
                errors.append(f"{where}: needs the version after it, as `# vX.Y.Z`: {line.strip()}")
        if posixpath.basename(name).lower() in ACTION_NAMES:
            for image in (image for runs in children(document, "runs") for image in children(runs, "image")):
                number, _ = line_of(text, image)
                ref = image.value if isinstance(image, yaml.ScalarNode) else ""
                beside = os.path.join(root, posixpath.dirname(name), ref)
                if not (DOCKER.fullmatch(ref) or (ref and "://" not in ref and os.path.isfile(beside))):
                    errors.append(f"{name}:{number}: runs.image is neither pinned by digest nor a Dockerfile here: {ref}")
    return targets


def main():
    root = sys.argv[1]
    git = subprocess.run(
        ["git", "-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        capture_output=True,
    )
    if git.returncode != 0:
        reason = " ".join(git.stderr.decode("utf-8", "replace").split())
        sys.exit(f"check_action_pins: git cannot list the files of {root}: {reason}")
    listed = git.stdout.decode("utf-8")
    workflow_dir = os.path.join(root, ".github", "workflows")
    workflows = [
        f".github/workflows/{name}"
        for name in (os.listdir(workflow_dir) if os.path.isdir(workflow_dir) else [])
        if name.lower().endswith((".yml", ".yaml"))
    ]
    if not workflows:
        sys.exit(f"check_action_pins: no workflow in {workflow_dir}")
    # A listed file that is gone from disk was deleted and not yet staged.
    actions = [
        name
        for name in listed.split("\0")
        if posixpath.basename(name).lower() in ACTION_NAMES and os.path.isfile(os.path.join(root, name))
    ]
    queue = sorted(set(workflows + actions))
    done = set()
    errors = []
    while queue:
        name = queue.pop(0)
        if name not in done:
            done.add(name)
            queue += check_file(root, name, errors)
    for error in errors:
        print(error)
    if errors:
        sys.exit(f"check_action_pins: {len(errors)} problem(s)")
    print(f"check_action_pins: {len(done)} file(s), everything pinned")


if __name__ == "__main__":
    main()
