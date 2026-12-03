import unittest

import setup_checkout


class ApmCommandTest(unittest.TestCase):
    def test_installed_apm_matching_the_lock_runs_directly(self):
        self.assertEqual(
            setup_checkout.apm_command('0.35.0', '0.35.0', has_uvx=True),
            ['apm', 'install', '--frozen'])

    def test_other_installed_version_runs_the_locked_version_through_uvx(self):
        # A newer APM rejects this lockfile, so the version that wrote it must run.
        self.assertEqual(
            setup_checkout.apm_command('0.38.0', '0.35.0', has_uvx=True),
            ['uvx', '--from', 'apm-cli==0.35.0', 'apm', 'install', '--frozen'])

    def test_missing_apm_uses_uvx_when_available(self):
        self.assertEqual(
            setup_checkout.apm_command(None, '0.35.0', has_uvx=True),
            ['uvx', '--from', 'apm-cli==0.35.0', 'apm', 'install', '--frozen'])

    def test_no_matching_apm_and_no_uvx_skips(self):
        self.assertIsNone(setup_checkout.apm_command('0.38.0', '0.35.0', has_uvx=False))
        self.assertIsNone(setup_checkout.apm_command(None, '0.35.0', has_uvx=False))


class VersionParsingTest(unittest.TestCase):
    def test_reads_the_version_that_wrote_the_lock(self):
        self.assertEqual(
            setup_checkout.locked_apm_version("lockfile_version: '1'\napm_version: 0.35.0\n"),
            '0.35.0')

    def test_reads_the_installed_version_from_the_cli_banner(self):
        self.assertEqual(
            setup_checkout.installed_version('Agent Package Manager (APM) CLI version 0.38.0\n'),
            '0.38.0')


if __name__ == '__main__':
    unittest.main()
