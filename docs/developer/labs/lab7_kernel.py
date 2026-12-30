"""Lab 7: talk to a Jupyter kernel and print every message (chapter 15).

Run it with a Python that has ipykernel, such as the LabX platform Python:
    data/python/bin/python docs/developer/labs/lab7_kernel.py            (Linux)
    data\\python\\Scripts\\python.exe docs\\developer\\labs\\lab7_kernel.py  (Windows)
"""
import queue

from jupyter_client.manager import KernelManager


def show(message):
    kind, content = message["msg_type"], message["content"]
    detail = {
        "status": lambda: content["execution_state"],
        "stream": lambda: "%s %r" % (content["name"], content["text"]),
        "execute_input": lambda: "In [%s]" % content["execution_count"],
        "execute_result": lambda: content["data"]["text/plain"],
        "display_data": lambda: ", ".join(content["data"]),
        "error": lambda: "%s: %s" % (content["ename"], content["evalue"]),
    }.get(kind, lambda: "")()
    print("   iopub  %-15s %s" % (kind, detail))


def run(client, code):
    print("\n>>> " + code.replace("\n", "\n... "))
    request_id = client.execute(code)
    while True:
        message = client.get_iopub_msg(timeout=30)
        if message["parent_header"].get("msg_id") != request_id:
            continue  # belongs to another request
        show(message)
        if message["msg_type"] == "status" and message["content"]["execution_state"] == "idle":
            break  # everything for this request has arrived
    while True:
        reply = client.get_shell_msg(timeout=30)
        if reply["parent_header"].get("msg_id") == request_id:
            print("   shell  execute_reply   " + reply["content"]["status"])
            return


manager = KernelManager()
manager.start_kernel()
first = manager.client()
first.start_channels()
try:
    first.wait_for_ready(timeout=60)
    run(first, "x = 20")
    run(first, "print('x is', x)\nx + 1")
    run(first, "1 / 0")

    print("\nA second client joins the same kernel, like a colleague opening the notebook:")
    second = manager.client()
    second.start_channels()
    second.wait_for_ready(timeout=60)
    run(second, "x")

    seen = []
    try:
        while True:
            seen.append(first.get_iopub_msg(timeout=1)["msg_type"])
    except queue.Empty:
        pass
    print("\nThe first client also received:", ", ".join(seen))
    second.stop_channels()
finally:
    first.stop_channels()
    manager.shutdown_kernel(now=True)
