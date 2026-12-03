"""Prepare a fresh checkout or worktree: tools, frontend dependencies, hooks and agent skills."""
import argparse
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
VERSION = re.compile(r'\d+\.\d+\.\d+')


def locked_apm_version(lock_text):
    match = re.search(r'^apm_version:\s*([^\s#]+)', lock_text, re.MULTILINE)
    return match.group(1).strip('\'"') if match else None


def installed_version(banner):
    match = VERSION.search(banner)
    return match.group(0) if match else None


def apm_command(installed, locked, has_uvx):
    """Restore skills with the APM version that wrote apm.lock.yaml.

    Other versions read the lockfile differently and fail the frozen install,
    so an installed APM is used only when it matches.
    """
    if installed is not None and installed == locked:
        return ['apm', 'install', '--frozen']
    if has_uvx and locked:
        return ['uvx', '--from', f'apm-cli=={locked}', 'apm', 'install', '--frozen']
    return None


def current_apm_version():
    if shutil.which('apm') is None:
        return None
    result = subprocess.run(['apm', '--version'], capture_output=True, text=True, check=False)
    return installed_version(result.stdout + result.stderr)


def steps():
    web = ROOT / 'web'
    yield ['mise', 'install'], ROOT
    yield ['mise', 'exec', '--', 'bun', 'install', '--frozen-lockfile'], web
    yield ['mise', 'exec', '--', 'bun', 'run', 'hooks:install'], web


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args(argv)
    for command, cwd in steps():
        print('+', ' '.join(command), flush=True)
        subprocess.run(command, cwd=cwd, check=True)
    locked = locked_apm_version((ROOT / 'apm.lock.yaml').read_text(encoding='utf-8'))
    installed = current_apm_version()
    # Skill outputs are not tracked; see docs/development-agents.md.
    command = apm_command(installed, locked, shutil.which('uvx') is not None)
    if command is None:
        print(f'APM {locked} (the version in apm.lock.yaml) was not found '
              f'(installed: {installed or "none"}) and uvx is unavailable, '
              'so agent skills were not restored. See docs/development-agents.md.',
              file=sys.stderr)
        return 0
    print('+', ' '.join(command), flush=True)
    subprocess.run(command, cwd=ROOT, check=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
