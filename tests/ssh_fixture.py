"""Loopback-only SSH peer for the native PTY smoke test. Requires asyncssh."""

import asyncio
import json
import os
from pathlib import Path

import asyncssh


class FixtureSession(asyncssh.SSHServerSession):
    def __init__(self, rotate):
        self.rotate = rotate
        self.pending = ""

    def connection_made(self, channel):
        self.channel = channel

    def shell_requested(self):
        return True

    def session_started(self):
        self.channel.write("FIXTURE READY\r\n")

    def terminal_size_changed(self, width, height, *_):
        self.channel.write(f"SIZE {width}x{height}\r\n")

    def data_received(self, data, _):
        self.pending += data.replace("\r", "\n")
        while "\n" in self.pending:
            line, self.pending = self.pending.split("\n", 1)
            if line == "burst":
                # More than twice the app's outstanding-output window.
                for i in range(5000):
                    self.channel.write(f"{i:04d} {'x' * 55}\r\n")
                self.channel.write("BURST COMPLETE\r\n")
            elif line == "rotate":
                self.rotate()
                self.channel.exit(0)
            elif line == "quit":
                self.channel.exit(0)


async def main():
    key = asyncssh.generate_private_key("ssh-ed25519")
    client_key = asyncssh.read_public_key("client.pub") if Path("client.pub").exists() else None
    password = os.environ.pop("NIGHTPORT_FIXTURE_PASSWORD")

    class Server(asyncssh.SSHServer):
        interactive = False

        def begin_auth(self, username):
            with Path("auth.count").open("a", encoding="ascii") as output:
                output.write("1\n")
            self.interactive = username == "nightport-interactive"
            return True

        def password_auth_supported(self):
            return not self.interactive

        def kbdint_auth_supported(self):
            return self.interactive

        def get_kbdint_challenge(self, username, lang, submethods):
            return ("Verification", "Confirm your account\r\nThen enter the code", "en",
                    [("Account", True), ("Code", False)])

        def validate_kbdint_response(self, username, responses):
            return self.interactive and responses == ["test-account", password]

        def validate_password(self, username, supplied):
            return username == "nightport-test" and supplied == password

        def public_key_auth_supported(self):
            return client_key is not None

        def validate_public_key(self, username, supplied):
            return username == "nightport-test" and supplied == client_key

        def session_requested(self):
            return FixtureSession(lambda: listener.update(
                server_host_keys=[asyncssh.generate_private_key("ssh-ed25519")]
            ))

    async with await asyncssh.listen(
        "127.0.0.1", 0, server_factory=Server, server_host_keys=[key],
        config=None, line_editor=False, kbdint_auth=True,
    ) as listener:
        Path("ready.tmp").write_text(json.dumps([listener.get_port(), key.get_fingerprint()]))
        Path("ready.tmp").replace("ready.json")
        await asyncio.sleep(120)


if __name__ == "__main__":
    asyncio.run(main())
