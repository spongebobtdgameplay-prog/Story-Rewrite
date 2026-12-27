const { Server: SocketServer } = require("socket.io");

const ActiveDeviceSessions = new Map();
const ActiveAccountSessions = new Map();
const OriginalServerOn = SocketServer.prototype.on;

// ... existing session guard implementation unchanged ...

require("./server-v35.js");
