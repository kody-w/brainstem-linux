"""Let Python inside the tab reach https sites.

A browser tab has no raw sockets. The machine's network card hands plain HTTP requests to the browser's own
fetch(), which does the real, encrypted connection. So here an https request is sent to that card in proxy form
("GET https://host/path") and the browser does the TLS. Nothing leaves the tab unencrypted.

github.com (signing in) is different: it refuses browsers. When a relay is set, Python makes the encrypted connection
itself, all the way to GitHub, and the relay only carries bytes it cannot read.
"""
import http.client
import os
import socket

GATEWAY = ("192.168.86.1", 80)
SEALED_HOSTS = {"github.com"}


def _sealed(conn):
    return conn.host in SEALED_HOSTS and os.path.exists("/run/sealed")


def _connect(self):
    if _sealed(self):
        return self._own_connect()
    timeout = self.timeout if isinstance(self.timeout, (int, float)) else None
    self.sock = socket.create_connection(GATEWAY, timeout)
    self.is_verified = True        # urllib3: the browser checked the certificate


def _wrap(cls):
    put = cls.putrequest

    def putrequest(self, method, url, *args, **kwargs):
        if url.startswith("/") and not _sealed(self):
            port = "" if self.port in (None, 443) else f":{self.port}"
            url = f"https://{self.host}{port}{url}"
        return put(self, method, url, *args, **kwargs)

    cls._own_connect = cls.connect
    cls.connect, cls.putrequest = _connect, putrequest


_wrap(http.client.HTTPSConnection)
try:
    import urllib3.connection
    _wrap(urllib3.connection.HTTPSConnection)
except ImportError:
    pass
