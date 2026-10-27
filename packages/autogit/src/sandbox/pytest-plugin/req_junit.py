"""pytest plugin that stamps ``@pytest.mark.req("REQ-###")`` IDs into JUnit XML.

Load with ``-p req_junit`` after putting this directory on ``PYTHONPATH``::

    PYTHONPATH=<plugin-dir> pytest -q -p no:cacheprovider -p req_junit --junitxml=out.xml

Or via a rootdir ``conftest.py``::

    pytest_plugins = "req_junit"

The plugin registers the ``req`` marker itself, so it works under
``--strict-markers``. Each ``req`` mark appends a ``("req", <id>)`` entry to
``item.user_properties``, which pytest serializes as a ``<property name="req"
value="..."/>`` inside the testcase's ``<properties>`` block in JUnit XML
(pytest >= 7).

Stacked marks are preserved in source top-to-bottom order. Marks with a missing
or non-string id are ignored and never break collection. Unmarked tests get no
properties.
"""

import pytest


def pytest_configure(config):
    config.addinivalue_line("markers", "req(id): requirement ID, e.g. REQ-001")


def pytest_collection_modifyitems(items):
    for item in items:
        marks = list(item.iter_markers(name="req"))
        # pytest records marks in application (bottom-up) order; reverse so the
        # resulting properties follow source top-to-bottom order.
        for mark in reversed(marks):
            rid = None
            if mark.args:
                rid = mark.args[0]
            elif "id" in mark.kwargs:
                rid = mark.kwargs["id"]
            if not isinstance(rid, str):
                continue
            item.user_properties.append(("req", rid))
