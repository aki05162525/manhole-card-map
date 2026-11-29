"""Run deploy.yml's shell steps with stub commands, as GitHub runs them (bash -e)."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from textwrap import dedent
import unittest

from test_workflow_checkout import ROOT, job, job_steps

MAIN = 'a' * 40
OLD = 'b' * 40


def step(job_text, name):
    """The step whose name is `name`, with its run script dedented."""
    for text in job_steps(job_text):
        if re.match(rf'name: {re.escape(name)}$', text, re.M):
            block = re.search(r'^ {8}run: \|\n((?:^ {10}[^\n]*\n|^\n)*)', text, re.M)
            if block is not None:
                return text, dedent(block[1])
            inline = re.search(r'^ {8}run: (.+)$', text, re.M)
            if inline is not None:
                return text, inline[1] + '\n'
            raise AssertionError(f'{name} has no run block')
    raise AssertionError(f'Missing step: {name}')


def env_value(step_text, key):
    match = re.search(rf'^ {{10}}{key}: (.+)$', step_text, re.M)
    return match[1] if match else None


class Stubs:
    """Executables on PATH that log their arguments and print a given output."""

    def __init__(self, temp):
        self.bin = Path(temp) / 'bin'
        self.bin.mkdir()
        self.log = Path(temp) / 'calls'
        self.log.touch()
        self.output = Path(temp) / 'output'
        self.output.touch()
        self.env_file = Path(temp) / 'env'
        self.env_file.touch()

    def add(self, name, stdout='', code=0):
        path = self.bin / name
        path.write_text('#!/bin/bash\n'
                        f'echo "{name} $*" >> "{self.log}"\n'
                        f"printf '%s' '{stdout}'\n"
                        f'exit {code}\n')
        path.chmod(0o755)

    def run(self, script, **env):
        return subprocess.run(
            ['bash', '-e', '-c', script], capture_output=True, text=True,
            env={'PATH': f'{self.bin}:/usr/bin:/bin', 'GITHUB_OUTPUT': str(self.output),
                 'GITHUB_ENV': str(self.env_file), **env})

    def calls(self):
        return self.log.read_text().splitlines()


GUARD = 'Refuse a commit that is no longer main'


class DeployGuardTest(unittest.TestCase):
    def guard(self, script, event, candidate, main=MAIN, gh_code=0, **env):
        with TemporaryDirectory() as temp:
            stubs = Stubs(temp)
            stubs.add('gh', main + '\n', gh_code)
            run = stubs.run(script, EVENT_NAME=event, CANDIDATE=candidate,
                            REPO='owner/repo', GH_TOKEN='token', **env)
            return run, stubs.output.read_text(), stubs.calls()

    def test_workflow_run_publishes_only_the_current_main(self):
        _, script = step(job('deploy.yml', 'guard'), GUARD)
        run, output, calls = self.guard(script, 'workflow_run', MAIN)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('current=true', output.splitlines())
        self.assertEqual(calls, ['gh api repos/owner/repo/git/ref/heads/main --jq .object.sha'])
        # A re-run CI of an older commit must not take production back to it.
        run, output, _ = self.guard(script, 'workflow_run', OLD)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('current=false', output.splitlines())
        self.assertNotIn('current=true', output.splitlines())

    def test_unknown_main_stops_instead_of_guessing(self):
        _, script = step(job('deploy.yml', 'guard'), GUARD)
        for main, code in [(MAIN, 1), ('', 0), ('not-a-sha', 0)]:
            with self.subTest(main=main, code=code):
                run, output, _ = self.guard(script, 'workflow_run', MAIN, main=main, gh_code=code)
                self.assertNotEqual(run.returncode, 0)
                self.assertNotIn('current=true', output)

    def test_manual_dispatch_is_not_compared(self):
        _, script = step(job('deploy.yml', 'guard'), GUARD)
        run, output, calls = self.guard(script, 'workflow_dispatch', '', gh_code=1)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('current=true', output.splitlines())
        self.assertEqual(calls, [])

    def test_guard_runs_from_the_workflow_before_any_candidate_checkout(self):
        # The candidate's own scripts may predate this guard, so it cannot live there.
        guard = job('deploy.yml', 'guard')
        self.assertNotIn('actions/checkout', guard)
        text, _ = step(guard, GUARD)
        self.assertEqual(env_value(text, 'CANDIDATE'), '${{ github.event.workflow_run.head_sha }}')
        self.assertEqual(env_value(text, 'EVENT_NAME'), '${{ github.event_name }}')
        self.assertIn('current: ${{ steps.guard.outputs.current }}', guard)
        for condition in ["vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'",
                          "github.event_name == 'workflow_dispatch'",
                          "github.ref == 'refs/heads/main'",
                          "github.event.workflow_run.conclusion == 'success'"]:
            self.assertIn(condition, guard)
        scope = job('deploy.yml', 'scope')
        self.assertIn('needs: guard', scope)
        self.assertIn("needs.guard.outputs.current == 'true'", scope)

    def test_deploy_job_rechecks_before_checkout_and_fails_when_stale(self):
        # Re-running only a failed deploy job reuses the old scope outputs.
        deploy = job('deploy.yml', 'deploy')
        steps = job_steps(deploy)
        self.assertRegex(steps[0], rf'(?m)^name: {GUARD}$')
        self.assertIn('actions/checkout', steps[1])
        text, script = step(deploy, GUARD)
        self.assertEqual(script, step(job('deploy.yml', 'guard'), GUARD)[1])
        require = env_value(text, 'REQUIRE_CURRENT')
        self.assertEqual(require, '"true"')
        run, _, _ = self.guard(script, 'workflow_run', OLD, REQUIRE_CURRENT='true')
        self.assertNotEqual(run.returncode, 0)
        run, _, _ = self.guard(script, 'workflow_run', MAIN, REQUIRE_CURRENT='true')
        self.assertEqual(run.returncode, 0, run.stderr)
        run, _, _ = self.guard(script, 'workflow_dispatch', '', REQUIRE_CURRENT='true')
        self.assertEqual(run.returncode, 0, run.stderr)

    def test_concurrency_queues_runs_instead_of_replacing_waiting_main(self):
        # Without queue: max, a re-run of an old CI replaces a pending deploy of the current main.
        workflow = (ROOT / '.github/workflows/deploy.yml').read_text(encoding='utf-8')
        match = re.search(r'^concurrency:\n((?:^  [^\n]*\n)*)', workflow, re.M)
        self.assertIsNotNone(match, 'Missing concurrency block')
        block = match[1]
        self.assertIn('  group: cloudflare-production\n', block)
        self.assertIn('  queue: max\n', block)
        self.assertNotIn('cancel-in-progress: true', block)


class DeployCommandFailureTest(unittest.TestCase):
    def test_d1_listing_failure_stops_before_migrations(self):
        _, script = step(job('deploy.yml', 'deploy'), 'Apply D1 migrations before the Worker')
        with TemporaryDirectory() as temp:
            stubs = Stubs(temp)
            stubs.add('node', '', 1)
            stubs.add('bun')
            run = stubs.run(script)
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(stubs.calls(), ['node scripts/deploy/wrangler-config.mjs d1'])

    def test_d1_empty_list_succeeds_and_each_binding_is_migrated(self):
        _, script = step(job('deploy.yml', 'deploy'), 'Apply D1 migrations before the Worker')
        for listing, bindings in [('\n', []), ('DB\nOTHER\n', ['DB', 'OTHER'])]:
            with self.subTest(listing=listing), TemporaryDirectory() as temp:
                stubs = Stubs(temp)
                stubs.add('node', listing)
                stubs.add('bun')
                run = stubs.run(script)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(stubs.calls()[1:],
                                 [f'bun run wrangler d1 migrations apply {b} --remote' for b in bindings])

    def test_api_health_failure_is_not_written_as_empty(self):
        _, script = step(job('deploy.yml', 'deploy'), 'Expect the API that the deployed config enables')
        with TemporaryDirectory() as temp:
            stubs = Stubs(temp)
            stubs.add('node', '', 1)
            run = stubs.run(script)
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(stubs.env_file.read_text(), '')
        with TemporaryDirectory() as temp:
            stubs = Stubs(temp)
            stubs.add('node', 'enabled\n')
            run = stubs.run(script)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(stubs.env_file.read_text(), 'API_HEALTH=enabled\n')


if __name__ == '__main__':
    unittest.main()
