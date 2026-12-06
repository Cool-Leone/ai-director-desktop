import importlib.util
from pathlib import Path
import queue
import threading
import unittest

spec = importlib.util.spec_from_file_location("aidirector_results", Path(__file__).with_name("aidirector_results.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ResultsTests(unittest.TestCase):
    def test_completion_survives_another_consumer_and_repeated_reads(self):
        records, lock = {}, threading.RLock()
        module.record_submission(records, lock, {"id": "bc1ca076-task", "history_list_snapshot": ["old.mp4"]})
        result_queue = module.ResultQueue(queue.Queue(), records, lock)
        event = {"task_id": "bc1ca076-task", "type": "complete", "message": "done", "data": ["old.mp4", "new.mp4"]}
        result_queue.put(event)
        self.assertEqual(result_queue.get(), event)
        self.assertTrue(result_queue.empty())
        for _ in range(2):
            self.assertEqual(records["bc1ca076-task"]["status"], "complete")
            self.assertEqual(records["bc1ca076-task"]["paths"], ["new.mp4"])
        result_queue.put({"task_id": "bc1ca076-task", "type": "log", "message": "cleanup"})
        self.assertEqual(records["bc1ca076-task"]["status"], "complete")

    def test_errors_and_other_media_do_not_create_video_results(self):
        records, lock = {}, threading.RLock()
        result_queue = module.ResultQueue(queue.Queue(), records, lock)
        result_queue.put({"task_id": "failed", "type": "error", "message": "GPU unavailable", "data": ["preview.png"]})
        self.assertEqual(records["failed"]["status"], "error")
        self.assertEqual(records["failed"]["paths"], [])

    def test_fast_completion_is_not_overwritten_by_submission(self):
        records, lock = {}, threading.RLock()
        result_queue = module.ResultQueue(queue.Queue(), records, lock)
        result_queue.put({"task_id": "fast-task", "type": "complete", "history_list": ["old.mp4", "new.mp4"]})
        module.record_submission(records, lock, {"id": "fast-task", "history_list_snapshot": ["old.mp4"]})
        self.assertEqual(records["fast-task"]["status"], "complete")
        self.assertEqual(records["fast-task"]["paths"], ["new.mp4"])


if __name__ == "__main__":
    unittest.main()
