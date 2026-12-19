"""Offline native capture tests. Run explicitly with Python and the vendored Hylyre dependencies."""

from contextlib import redirect_stderr, redirect_stdout
import copy
import importlib.util
from io import BytesIO, StringIO
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


PROFILE = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(PROFILE / "vendor/hylyre/src"))
from hylyre.cli.commands import loop_cmd  # noqa: E402
from PIL import Image  # noqa: E402

SPEC = importlib.util.spec_from_file_location("capture_case_facts", PROFILE / "harness/capture-case-facts.py")
assert SPEC and SPEC.loader
entry = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(entry)

TREE = {
    "schema_version": "hylyre-hypium-ui-dump-v1",
    "source": "hypium.UiTree",
    "tree": {"attributes": {"type": "root", "bounds": "[0,0][8,8]"}, "children": [
        {"attributes": {"type": "Text", "text": "合成控件", "bounds": "[0,0][8,8]", "ignored": "not in minimal output"}},
    ]},
}
with BytesIO() as image_buffer:
    Image.new("RGB", (8, 8), "red").save(image_buffer, format="JPEG")
    JPEG = image_buffer.getvalue()


class FakeDriver:
    def __init__(self, device_sn, calls, failures=(), image=JPEG, on_close=None):
        self.device_sn = device_sn
        self.calls = calls
        self.failures = failures
        self.image = image
        self.on_close = on_close

    def mark(self, operation):
        self.calls.append((operation, self.device_sn))
        if operation in self.failures:
            raise RuntimeError(f"synthetic {operation} error")

    async def connect(self):
        self.mark("connect")

    async def dump_ui(self):
        self.mark("tree")
        return copy.deepcopy(TREE)

    async def screenshot(self):
        self.mark("screenshot")
        return self.image

    async def close(self):
        if self.on_close:
            self.on_close()
        self.mark("close")


class PairedCaptureTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="maison-capture-facts-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.dump = self.root / "before-ui-dump.json"
        self.shot = self.root / "before-screenshot.png"
        self.calls = []

    def run_entry(self, failures=(), image=JPEG, selected=True):
        def before_close():
            self.assertFalse(self.dump.exists())
            self.assertFalse(self.shot.exists())

        args = ["--dump-out", str(self.dump), "--screenshot-out", str(self.shot)]
        if selected:
            args += ["--device-sn", "fixture-device"]
        err = StringIO()
        with patch.object(entry, "HypiumDriver", side_effect=lambda **kw: FakeDriver(
            kw["device_sn"], self.calls, failures, image, before_close
        )), redirect_stdout(StringIO()), redirect_stderr(err):
            status = entry.main(args)
        return status, err.getvalue()

    def assert_lifecycle(self, operations, target="fixture-device"):
        self.assertEqual(self.calls, [(operation, target) for operation in operations])

    def test_normal_format_matches_native_cli_byte_for_byte_and_uses_one_connection(self):
        old_dump, old_shot = self.root / "old.json", self.root / "old.png"
        old_calls = []
        with patch.object(loop_cmd, "HypiumDriver", side_effect=lambda **kw: FakeDriver(kw["device_sn"], old_calls)):
            loop_cmd.execute_dump_ui_file(device_sn="fixture-device", out=old_dump)
            loop_cmd.execute_screenshot_file(device_sn="fixture-device", out=old_shot)
        self.assertEqual([op for op, _ in old_calls], ["connect", "tree", "close", "connect", "screenshot", "close"])
        self.assertEqual(self.run_entry()[0], 0)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"])
        self.assertEqual(self.dump.read_bytes(), old_dump.read_bytes())
        self.assertEqual(self.shot.read_bytes(), old_shot.read_bytes())

    def test_tree_error_still_publishes_actual_png_after_close(self):
        status, error = self.run_entry(failures=("tree",))
        self.assertEqual(status, 1)
        self.assertIn("case facts tree error: synthetic tree error", error)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"])
        self.assertFalse(self.dump.exists())
        with Image.open(self.shot) as image:
            self.assertEqual((image.format, image.size), ("PNG", (8, 8)))

    def test_screenshot_error_still_publishes_actual_tree_after_close(self):
        status, error = self.run_entry(failures=("screenshot",))
        self.assertEqual(status, 2)
        self.assertIn("case facts screenshot error: synthetic screenshot error", error)
        self.assertNotIn("case facts tree error:", error)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"])
        self.assertIn("合成控件", self.dump.read_text(encoding="utf-8"))
        self.assertFalse(self.shot.exists())

    def test_invalid_image_is_not_published(self):
        status, _ = self.run_entry(image=b"invalid image")
        self.assertEqual(status, 2)
        self.assertTrue(self.dump.is_file())
        self.assertFalse(self.shot.exists())

    def test_both_capture_errors_publish_neither(self):
        status, error = self.run_entry(failures=("tree", "screenshot"))
        self.assertEqual(status, 3)
        self.assertIn("case facts tree error:", error)
        self.assertIn("case facts screenshot error:", error)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"])
        self.assertFalse(self.dump.exists() or self.shot.exists())

    def test_connect_failure_does_not_restart_or_publish(self):
        status, error = self.run_entry(failures=("connect",))
        self.assertEqual(status, 3)
        self.assertIn("synthetic connect error", error)
        self.assert_lifecycle(["connect", "close"])
        self.assertFalse(self.dump.exists() or self.shot.exists())

    def test_close_failure_does_not_publish_either_captured_part(self):
        status, error = self.run_entry(failures=("close",))
        self.assertEqual(status, 3)
        self.assertIn("synthetic close error", error)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"])
        self.assertFalse(self.dump.exists() or self.shot.exists())

    def test_omitting_device_retains_native_default(self):
        self.assertEqual(self.run_entry(selected=False)[0], 0)
        self.assert_lifecycle(["connect", "tree", "screenshot", "close"], target=None)

    def test_controlled_first_connection_failure_exposes_old_second_connection_opportunity(self):
        # A transport fake can prove the opportunity, not its frequency on a real device.
        old_calls = []
        first = FakeDriver("fixture-device", old_calls, failures=("connect",))
        second = FakeDriver("fixture-device", old_calls)
        with patch.object(loop_cmd, "HypiumDriver", side_effect=[first, second]):
            with self.assertRaisesRegex(RuntimeError, "synthetic connect error"):
                loop_cmd.execute_dump_ui_file(device_sn="fixture-device", out=self.root / "old.json")
            loop_cmd.execute_screenshot_file(device_sn="fixture-device", out=self.root / "old.png")
        self.assertEqual([op for op, _ in old_calls], ["connect", "close", "connect", "screenshot", "close"])
        self.assertTrue((self.root / "old.png").is_file())
        self.assertEqual(self.run_entry(failures=("connect",))[0], 3)
        self.assert_lifecycle(["connect", "close"])
        self.assertFalse(self.dump.exists() or self.shot.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
