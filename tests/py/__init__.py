import os, tempfile
os.environ.setdefault("PAUSE_CHECK_DB", os.path.join(tempfile.mkdtemp(), "test.db"))
