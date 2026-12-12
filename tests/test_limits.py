from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from server.collectors import limits


def _make_executable(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def _valid_usage_json(group_name: str = "Gemini Pro", remaining: float = 0.75) -> str:
    return json.dumps(
        {
            "command": {
                "data": {
                    "groups": [
                        {
                            "name": group_name,
                            "description": "Test quota group",
                            "buckets": [
                                {
                                    "id": "b1",
                                    "name": "5-hour",
                                    "window": "5h",
                                    "remaining_fraction": remaining,
                                    "reset_time": "2026-12-07T00:00:00Z",
                                }
                            ],
                        }
                    ]
                }
            }
        }
    )


class AntigravityDiscoveryFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.fake_home = self.root / "home" / "secretuser"
        self.fake_home.mkdir(parents=True)
        self.fake_t3_userdata = self.fake_home / ".t3" / "userdata"
        self.fake_t3_userdata.mkdir(parents=True)

        self._patches = [
            mock.patch.object(limits, "HOME", self.fake_home),
            mock.patch.object(limits, "T3_USERDATA_DIR", self.fake_t3_userdata),
            mock.patch.object(limits, "AGY_BIN", ""),
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": ""}, clear=False),
            mock.patch.object(limits.shutil, "which", return_value=None),
            mock.patch.object(limits, "_SYSTEM_AGY_PATHS", ()),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def _create_t3_binary(self, release_id: str = "rel-1") -> Path:
        pdir = self.fake_home / ".t3" / "tools" / "antigravity-acp" / "linux-x64"
        bin_path = _make_executable(pdir / "versions" / release_id / "antigravity")
        (pdir / "active.json").write_text(
            json.dumps({"releaseId": release_id}), encoding="utf-8"
        )
        return bin_path

    def _create_t3_usage_home(self, profile_id: str, mtime: float) -> Path:
        usage_home = (
            self.fake_t3_userdata / "providers" / "antigravity" / profile_id / "usage-home"
        )
        token_path = usage_home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
        token_path.parent.mkdir(parents=True, exist_ok=True)
        token_path.write_text("dummy-token", encoding="utf-8")
        os.utime(token_path, (mtime, mtime))
        return usage_home

    def test_env_override_takes_precedence_over_path_and_t3(self) -> None:
        custom_bin = _make_executable(self.root / "custom" / "my-agy")
        path_bin = _make_executable(self.root / "pathbin" / "agy")
        self._create_t3_binary()
        self._create_t3_usage_home("prof-a", mtime=1000.0)

        calls: list[list[str]] = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            self.assertEqual(kwargs.get("stdin"), subprocess.DEVNULL)
            return subprocess.CompletedProcess(
                cmd, 0, stdout=_valid_usage_json("Custom Env"), stderr=""
            )

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(custom_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            result = limits._fetch_antigravity()

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], str(custom_bin))
        self.assertEqual(result["groups"][0]["name"], "Custom Env")

    def test_missing_env_override_falls_back_to_standalone_agy(self) -> None:
        path_bin = _make_executable(self.root / "pathbin" / "agy")
        missing_bin = self.root / "does-not-exist" / "agy"

        def fake_run(cmd, **kwargs):
            return subprocess.CompletedProcess(
                cmd, 0, stdout=_valid_usage_json("PATH Agy"), stderr=""
            )

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(missing_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            result = limits._fetch_antigravity()

        self.assertEqual(result["groups"][0]["name"], "PATH Agy")

    def test_standalone_agy_discovered_in_common_user_bin_path(self) -> None:
        bun_agy = _make_executable(self.fake_home / ".bun" / "bin" / "agy")
        calls: list[str] = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd[0])
            return subprocess.CompletedProcess(
                cmd, 0, stdout=_valid_usage_json("Bun Agy"), stderr=""
            )

        with mock.patch.object(limits.subprocess, "run", side_effect=fake_run):
            result = limits._fetch_antigravity()

        self.assertEqual(calls, [str(bun_agy)])
        self.assertEqual(result["groups"][0]["name"], "Bun Agy")

    def test_fallback_on_nonzero_timeout_invalid_json_and_empty_groups(self) -> None:
        env_bin = _make_executable(self.root / "env" / "agy")
        path_bin = _make_executable(self.root / "path" / "agy")
        local_bin = _make_executable(self.fake_home / ".local" / "bin" / "agy")
        t3_bin = self._create_t3_binary()
        newer_home = self._create_t3_usage_home("prof-newer", mtime=2000.0)
        older_home = self._create_t3_usage_home("prof-older", mtime=1000.0)

        seen: list[tuple[str, str | None]] = []

        def fake_run(cmd, **kwargs):
            self.assertEqual(kwargs.get("stdin"), subprocess.DEVNULL)
            env = kwargs.get("env")
            seen.append((cmd[0], env.get("HOME") if env else None))
            if cmd[0] == str(env_bin):
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="failed")
            if cmd[0] == str(path_bin):
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=20)
            if cmd[0] == str(local_bin):
                return subprocess.CompletedProcess(cmd, 0, stdout="{not valid json", stderr="")
            if cmd[0] == str(t3_bin) and env and env.get("HOME") == str(newer_home):
                return subprocess.CompletedProcess(
                    cmd,
                    0,
                    stdout=json.dumps({"command": {"data": {"groups": []}}}),
                    stderr="",
                )
            if cmd[0] == str(t3_bin) and env and env.get("HOME") == str(older_home):
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=_valid_usage_json("Older T3 Profile", 0.5), stderr=""
                )
            self.fail(f"Unexpected invocation: {cmd} env={env}")

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(env_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            result = limits._fetch_antigravity()

        self.assertEqual(
            seen,
            [
                (str(env_bin), None),
                (str(path_bin), None),
                (str(local_bin), None),
                (str(t3_bin), str(newer_home)),
                (str(t3_bin), str(older_home)),
            ],
        )
        self.assertEqual(result["groups"][0]["name"], "Older T3 Profile")
        self.assertEqual(result["groups"][0]["windows"][0]["remainingPct"], 50.0)

    def test_multiple_t3_profiles_newest_fails_falls_back_to_older(self) -> None:
        t3_bin = self._create_t3_binary()
        newer_home = self._create_t3_usage_home("prof-new", mtime=5000.0)
        older_home = self._create_t3_usage_home("prof-old", mtime=3000.0)

        homes_tried: list[str | None] = []

        def fake_run(cmd, **kwargs):
            env = kwargs.get("env") or {}
            homes_tried.append(env.get("HOME"))
            if env.get("HOME") == str(newer_home):
                return subprocess.CompletedProcess(
                    cmd, 1, stdout="", stderr="Authentication required"
                )
            return subprocess.CompletedProcess(
                cmd, 0, stdout=_valid_usage_json("Recovered Profile"), stderr=""
            )

        with mock.patch.object(limits.subprocess, "run", side_effect=fake_run):
            result = limits._fetch_antigravity()

        self.assertEqual(homes_tried, [str(newer_home), str(older_home)])
        self.assertEqual(result["groups"][0]["name"], "Recovered Profile")

    def test_t3_binary_without_usage_home_fails_fast_without_spawning(self) -> None:
        self._create_t3_binary()
        acp_dir = (
            self.fake_t3_userdata / "providers" / "antigravity" / "deadbeef9999" / "antigravity-acp"
        )
        acp_dir.mkdir(parents=True)

        with mock.patch.object(limits.subprocess, "run") as mock_run:
            with self.assertRaises(RuntimeError) as ctx:
                limits._fetch_antigravity()

        mock_run.assert_not_called()
        msg = str(ctx.exception)
        self.assertIn("usage-home", msg)
        self.assertNotIn("secretuser", msg)
        self.assertNotIn("deadbeef9999", msg)

    def test_all_candidates_fail_summarizes_without_leaking_paths_or_tokens(self) -> None:
        env_bin = _make_executable(self.root / "secretdir" / "custom-agy")
        path_bin = _make_executable(self.fake_home / "bin" / "agy")
        t3_bin = self._create_t3_binary()
        self._create_t3_usage_home("deadbeef1234", mtime=1000.0)

        def fake_run(cmd, **kwargs):
            if cmd[0] == str(env_bin):
                return subprocess.CompletedProcess(
                    cmd,
                    1,
                    stdout="",
                    stderr=(
                        "Error reading /home/secretuser/.t3/userdata/providers/antigravity/deadbeef1234/creds "
                        "Authorization: Bearer abc.def.ghi "
                        "{\"access_token\": \"gho_SuperSecretToken987654\"} "
                        "refresh=1//0gAbCdEfGhIj-secret "
                        "AIzaSyA-secret-key-value "
                        "https://accounts.google.com/auth?client_id=999&state=secretstate"
                    ),
                )
            if cmd[0] == str(path_bin):
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=20)
            if cmd[0] == str(t3_bin):
                return subprocess.CompletedProcess(
                    cmd,
                    0,
                    stdout=json.dumps({"command": {"data": {"groups": []}}}),
                    stderr="",
                )
            self.fail(f"Unexpected cmd: {cmd}")

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(env_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                limits._fetch_antigravity()

        msg = str(ctx.exception)
        # Concise per-source summary
        self.assertIn("env override", msg)
        self.assertIn("agy (PATH)", msg)
        self.assertIn("timed out", msg)
        self.assertIn("t3 antigravity", msg)
        self.assertIn("empty quota groups", msg)

        # No sensitive paths, profile IDs, URLs, or tokens
        for forbidden in (
            "secretuser",
            "secretdir",
            "deadbeef1234",
            "abc.def.ghi",
            "gho_SuperSecretToken987654",
            "1//0gAbCdEfGhIj-secret",
            "AIzaSyA-secret-key-value",
            "client_id=999",
            "secretstate",
            str(self.root),
        ):
            self.assertNotIn(forbidden, msg)

    def test_no_candidates_found_reports_clear_error(self) -> None:
        with mock.patch.object(limits.subprocess, "run") as mock_run:
            with self.assertRaises(RuntimeError) as ctx:
                limits._fetch_antigravity()

        mock_run.assert_not_called()
        msg = str(ctx.exception)
        self.assertIn("CCSERVER_AGY_BIN", msg)
        self.assertNotIn("secretuser", msg)

    def test_deduplicates_identical_binary_paths(self) -> None:
        local_agy = _make_executable(self.fake_home / ".local" / "bin" / "agy")
        calls: list[str] = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd[0])
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="boom")

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(local_agy)}),
            mock.patch.object(limits.shutil, "which", return_value=str(local_agy)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            with self.assertRaises(RuntimeError):
                limits._fetch_antigravity()

        self.assertEqual(len(calls), 1)

    def test_oserror_falls_back_and_does_not_leak_filename(self) -> None:
        env_bin = _make_executable(self.root / "secretdir" / "broken-agy")
        path_bin = _make_executable(self.root / "pathbin" / "agy")

        def fake_run(cmd, **kwargs):
            if cmd[0] == str(env_bin):
                raise PermissionError(13, "Permission denied", str(env_bin))
            return subprocess.CompletedProcess(
                cmd, 0, stdout=_valid_usage_json("Fallback After OSError"), stderr=""
            )

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(env_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
        ):
            result = limits._fetch_antigravity()

        self.assertEqual(result["groups"][0]["name"], "Fallback After OSError")

        # When both fail, OSError filename must not leak
        def both_fail(cmd, **kwargs):
            raise PermissionError(13, "Permission denied", cmd[0])

        with (
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": str(env_bin)}),
            mock.patch.object(limits.shutil, "which", return_value=str(path_bin)),
            mock.patch.object(limits.subprocess, "run", side_effect=both_fail),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                limits._fetch_antigravity()

        msg = str(ctx.exception)
        self.assertIn("exec failed (Permission denied)", msg)
        self.assertNotIn("secretdir", msg)
        self.assertNotIn("broken-agy", msg)

    def test_sanitize_cli_error_redacts_auth_headers_json_keys_and_refresh_tokens(self) -> None:
        samples = [
            ("Authorization: Bearer abc.def.ghi", "abc.def.ghi"),
            ('{"access_token": "gho_SuperSecretToken987654"}', "gho_SuperSecretToken987654"),
            ('{"api_key": "AIzaSyA-secret-key-value"}', "AIzaSyA-secret-key-value"),
            ("refresh failed 1//0gAbCdEfGhIj-secret", "1//0gAbCdEfGhIj-secret"),
            ("failed ~/secret/antigravity-token: denied", "secret/antigravity-token"),
        ]
        for raw, secret in samples:
            sanitized = limits._sanitize_cli_error(1, raw)
            self.assertNotIn(secret, sanitized, f"Leaked {secret!r} in {sanitized!r}")

    def test_bare_env_override_not_on_path_does_not_resolve_cwd_file(self) -> None:
        cwd_bin = _make_executable(self.root / "my-custom-agy")
        path_bin = _make_executable(self.root / "pathbin" / "agy")
        prev_cwd = os.getcwd()
        os.chdir(self.root)
        try:
            calls: list[str] = []

            def fake_run(cmd, **kwargs):
                calls.append(cmd[0])
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=_valid_usage_json("PATH Fallback"), stderr=""
                )

            with (
                mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": "my-custom-agy"}),
                mock.patch.object(limits.shutil, "which", side_effect=lambda name: str(path_bin) if name == "agy" else None),
                mock.patch.object(limits.subprocess, "run", side_effect=fake_run),
            ):
                result = limits._fetch_antigravity()

            self.assertEqual(calls, [str(path_bin)])
            self.assertEqual(result["groups"][0]["name"], "PATH Fallback")

            # Explicit relative path ./my-custom-agy resolves to absolute path
            resolved = limits._resolve_override_bin("./my-custom-agy")
            self.assertEqual(resolved, cwd_bin.resolve())
        finally:
            os.chdir(prev_cwd)

    def test_multiple_t3_binaries_and_profiles_try_every_combination(self) -> None:
        pdir = self.fake_home / ".t3" / "tools" / "antigravity-acp" / "linux-x64"
        active_bin = _make_executable(pdir / "versions" / "rel-active" / "antigravity")
        older_bin = _make_executable(pdir / "versions" / "rel-older" / "antigravity")
        (pdir / "active.json").write_text(json.dumps({"releaseId": "rel-active"}), encoding="utf-8")

        newer_home = self._create_t3_usage_home("prof-new", mtime=5000.0)
        older_home = self._create_t3_usage_home("prof-old", mtime=3000.0)

        tried: list[tuple[str, str | None]] = []

        def fake_run(cmd, **kwargs):
            env = kwargs.get("env") or {}
            tried.append((cmd[0], env.get("HOME")))
            if cmd[0] == str(older_bin) and env.get("HOME") == str(older_home):
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=_valid_usage_json("Older Bin + Older Profile"), stderr=""
                )
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="failed")

        with mock.patch.object(limits.subprocess, "run", side_effect=fake_run):
            result = limits._fetch_antigravity()

        self.assertEqual(
            tried,
            [
                (str(active_bin), str(newer_home)),
                (str(active_bin), str(older_home)),
                (str(older_bin), str(newer_home)),
                (str(older_bin), str(older_home)),
            ],
        )
        self.assertEqual(result["groups"][0]["name"], "Older Bin + Older Profile")


class _UsageResp:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return json.dumps({"rate_limit": {}, "plan_type": "plus"}).encode()


class CodexMultiAccountTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self.userdata = self.home / ".t3" / "userdata"
        self.userdata.mkdir(parents=True)
        self.patches = [
            mock.patch.object(limits, "HOME", self.home),
            mock.patch.object(limits, "T3_USERDATA_DIR", self.userdata),
            mock.patch.object(limits, "CODEX_AUTH_PATH", self.home / ".codex" / "auth.json"),
            # Keep the other providers off the network and off the real home.
            mock.patch.object(limits, "_fetch_antigravity", side_effect=RuntimeError("stub")),
            mock.patch.object(limits, "_fetch_claude", side_effect=RuntimeError("stub")),
            mock.patch.object(limits, "_fetch_cursor", side_effect=RuntimeError("stub")),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in reversed(self.patches):
            patcher.stop()
        self._tmp.cleanup()

    def add_account(self, folder: str, account_id: str) -> Path:
        home = self.home / folder
        home.mkdir(parents=True, exist_ok=True)
        path = home / "auth.json"
        path.write_text(
            json.dumps({"tokens": {"access_token": "secret-token", "account_id": account_id}}),
            encoding="utf-8",
        )
        return path

    def write_t3_settings(self, *homes: Path) -> None:
        instances = {"codex": {"driver": "codex", "config": {}}}
        for i, home in enumerate(homes, start=2):
            instances[f"codex_{i}"] = {"driver": "codex", "config": {"homePath": str(home)}}
        (self.userdata / "settings.json").write_text(
            json.dumps({"providerInstances": instances}), encoding="utf-8"
        )

    def codex_cards(self, urlopen) -> list[dict]:
        with mock.patch.object(limits.urllib.request, "urlopen", side_effect=urlopen):
            result = limits.collect_limits(limits.OnDemandCache())
        self.assertNotIn("secret-token", json.dumps(result))
        self.assertNotIn("access_token", json.dumps(result))
        return [p for p in result["providers"] if p["id"].startswith("codex")]

    def test_scan_ignores_other_folders_and_errors_stay_per_card(self) -> None:
        self.add_account(".codex", "acct1")
        self.add_account(".codex-2", "acct2")
        self.add_account(".codex_3", "acct3")
        (self.home / ".codex-backup").mkdir()
        self.add_account(".codexfoo", "acctfoo")
        (self.home / ".codex-4").mkdir()  # no auth.json

        def fake_urlopen(req, timeout):
            if req.get_header("Chatgpt-account-id") == "acct2":
                raise limits.urllib.error.HTTPError(req.full_url, 429, "rate", {"Retry-After": "60"}, None)
            return _UsageResp()

        cards = self.codex_cards(fake_urlopen)
        self.assertEqual([c["id"] for c in cards], ["codex", "codex-2", "codex-3"])
        self.assertEqual([c["ok"] for c in cards], [True, False, True])
        self.assertTrue(all(re.fullmatch(r"codex(-\d+)?", c["id"]) for c in cards))
        self.assertEqual([c["data"]["name"] for c in cards if c["data"]], ["Codex (1)", "Codex (3)"])

    def test_codex_cards_come_first(self) -> None:
        self.add_account(".codex", "acct1")
        self.add_account(".codex-2", "acct2")
        with mock.patch.object(limits.urllib.request, "urlopen", side_effect=lambda req, timeout: _UsageResp()):
            result = limits.collect_limits(limits.OnDemandCache())
        self.assertEqual(
            [p["id"] for p in result["providers"]], ["codex", "codex-2", "antigravity", "claude", "cursor"]
        )

    def test_single_account_is_not_numbered(self) -> None:
        self.add_account(".codex", "acct1")
        cards = self.codex_cards(lambda req, timeout: _UsageResp())
        self.assertEqual([c["data"]["name"] for c in cards], ["Codex"])

    def test_t3_homes_are_added_to_default_home(self) -> None:
        default = self.add_account(".codex", "acct1")
        work = self.add_account("accounts/.codex-7", "acct7")
        self.write_t3_settings(work.parent)
        self.assertEqual(limits._codex_auth_paths(), [default, work])
        cards = self.codex_cards(lambda req, timeout: _UsageResp())
        self.assertEqual([c["id"] for c in cards], ["codex", "codex-7"])

    def test_card_ids_follow_folder_not_position(self) -> None:
        self.add_account(".codex-3", "acct3")
        cards = self.codex_cards(lambda req, timeout: _UsageResp())
        self.assertEqual([c["id"] for c in cards], ["codex-3"])

    def test_same_account_in_two_homes_is_one_card(self) -> None:
        self.add_account(".codex", "same")
        self.add_account(".codex-2", "same")
        cards = self.codex_cards(lambda req, timeout: _UsageResp())
        self.assertEqual([c["id"] for c in cards], ["codex"])

    def test_no_codex_home_keeps_single_codex_card(self) -> None:
        cards = self.codex_cards(lambda req, timeout: _UsageResp())
        self.assertEqual([c["id"] for c in cards], ["codex"])
        self.assertFalse(cards[0]["ok"])


class AntigravityT3InstanceTests(unittest.TestCase):
    """One card per Antigravity instance T3 Code has configured."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self.userdata = self.home / ".t3" / "userdata"
        self.userdata.mkdir(parents=True)
        pdir = self.home / ".t3" / "tools" / "antigravity-acp" / "linux-x64"
        self.bin = _make_executable(pdir / "versions" / "rel-1" / "antigravity")
        (pdir / "active.json").write_text(json.dumps({"releaseId": "rel-1"}), encoding="utf-8")
        self.patches = [
            mock.patch.object(limits, "HOME", self.home),
            mock.patch.object(limits, "T3_USERDATA_DIR", self.userdata),
            mock.patch.object(limits, "AGY_BIN", ""),
            mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": ""}, clear=False),
            mock.patch.object(limits.shutil, "which", return_value=None),
            mock.patch.object(limits, "_SYSTEM_AGY_PATHS", ()),
            mock.patch.object(limits, "_codex_auth_paths", return_value=[]),
            mock.patch.object(limits, "_fetch_claude", side_effect=RuntimeError("stub")),
            mock.patch.object(limits, "_fetch_cursor", side_effect=RuntimeError("stub")),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self) -> None:
        for p in reversed(self.patches):
            p.stop()
        self._tmp.cleanup()

    def write_settings(self, instances: dict) -> None:
        (self.userdata / "settings.json").write_text(
            json.dumps({"providerInstances": instances}), encoding="utf-8"
        )

    def sign_in(self, instance_id: str) -> Path:
        import hashlib

        usage_home = (
            self.userdata / "providers" / "antigravity"
            / hashlib.sha256(instance_id.encode()).hexdigest() / "usage-home"
        )
        token = usage_home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
        token.parent.mkdir(parents=True, exist_ok=True)
        token.write_text("dummy-token", encoding="utf-8")
        return usage_home

    def collect(self, fake_run) -> list[dict]:
        with mock.patch.object(limits.subprocess, "run", side_effect=fake_run):
            result = limits.collect_limits(limits.OnDemandCache())
        self.assertNotIn("dummy-token", json.dumps(result))
        return [p for p in result["providers"] if p["id"].startswith("antigravity")]

    def test_each_t3_instance_gets_its_own_card(self) -> None:
        self.write_settings({
            "antigravity": {"driver": "antigravity", "displayName": "Antigravity"},
            "codex": {"driver": "codex"},
            "antigravity_2": {"driver": "antigravity", "displayName": "Antigravity"},
        })
        old_home = self.sign_in("antigravity")
        new_home = self.sign_in("antigravity_2")
        remaining = {str(old_home): 0.9, str(new_home): 0.4}

        def fake_run(cmd, **kwargs):
            frac = remaining[kwargs["env"]["HOME"]]
            return subprocess.CompletedProcess(cmd, 0, stdout=_valid_usage_json(remaining=frac), stderr="")

        cards = self.collect(fake_run)
        self.assertEqual([c["id"] for c in cards], ["antigravity", "antigravity-2"])
        self.assertEqual([c["data"]["name"] for c in cards], ["Antigravity (1)", "Antigravity (2)"])
        self.assertEqual(
            [c["data"]["groups"][0]["windows"][0]["remainingPct"] for c in cards], [90.0, 40.0]
        )

    def test_unsigned_instance_errors_on_its_own_card_only(self) -> None:
        self.write_settings({
            "antigravity": {"driver": "antigravity"},
            "antigravity_2": {"driver": "antigravity", "displayName": "Work"},
        })
        self.sign_in("antigravity")
        ok = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout=_valid_usage_json(), stderr="")
        cards = self.collect(ok)
        self.assertEqual([c["ok"] for c in cards], [True, False])
        self.assertIn("not signed in", cards[1]["error"])
        self.assertNotIn(str(self.home), cards[1]["error"])

    def test_custom_display_name_is_used(self) -> None:
        self.write_settings({"antigravity_work": {"driver": "antigravity", "displayName": "Work"}})
        self.sign_in("antigravity_work")
        ok = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout=_valid_usage_json(), stderr="")
        cards = self.collect(ok)
        self.assertEqual([(c["id"], c["data"]["name"]) for c in cards], [("antigravity-work", "Work")])

    def test_disabled_instances_are_skipped(self) -> None:
        self.write_settings({
            "antigravity": {"driver": "antigravity"},
            "antigravity_2": {"driver": "antigravity", "enabled": False},
        })
        self.sign_in("antigravity")
        ok = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, stdout=_valid_usage_json(), stderr="")
        cards = self.collect(ok)
        self.assertEqual([(c["id"], c["data"]["name"]) for c in cards], [("antigravity", "Antigravity")])

    def test_no_t3_instances_falls_back_to_default_discovery(self) -> None:
        with mock.patch.object(limits, "_fetch_antigravity", return_value={
            "id": "antigravity", "name": "Antigravity", "plan": "x", "source": "agy", "groups": [],
        }) as default:
            cards = self.collect(lambda cmd, **kw: None)
        default.assert_called_once()
        self.assertEqual([c["id"] for c in cards], ["antigravity"])

    def test_env_override_keeps_default_discovery(self) -> None:
        self.write_settings({"antigravity_2": {"driver": "antigravity"}})
        with mock.patch.dict(os.environ, {"CCSERVER_AGY_BIN": "/opt/agy"}), mock.patch.object(
            limits, "_fetch_antigravity", side_effect=RuntimeError("stub")
        ) as default:
            cards = self.collect(lambda cmd, **kw: None)
        default.assert_called_once()
        self.assertEqual([c["id"] for c in cards], ["antigravity"])


if __name__ == "__main__":
    unittest.main()
