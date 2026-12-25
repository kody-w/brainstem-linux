"""Let Python inside the tab reach https sites.

A browser tab has no raw sockets. The machine's network card hands plain HTTP requests to the browser's own
fetch(), which does the real, encrypted connection. So here an https request is sent to that card in proxy form
("GET https://host/path") and the browser does the TLS. Nothing leaves the tab unencrypted.
"""
import http.client
import socket

GATEWAY = ("192.168.86.1", 80)


def _connect(self):
    timeout = self.timeout if isinstance(self.timeout, (int, float)) else None
    self.sock = socket.create_connection(GATEWAY, timeout)
    self.is_verified = True        # urllib3: the browser checked the certificate


def _wrap(cls):
    put = cls.putrequest

    def putrequest(self, method, url, *args, **kwargs):
        if url.startswith("/"):
            port = "" if self.port in (None, 443) else f":{self.port}"
            url = f"https://{self.host}{port}{url}"
        return put(self, method, url, *args, **kwargs)

    cls.connect, cls.putrequest = _connect, putrequest


_wrap(http.client.HTTPSConnection)
try:
    import urllib3.connection
    _wrap(urllib3.connection.HTTPSConnection)
except ImportError:
    pass
