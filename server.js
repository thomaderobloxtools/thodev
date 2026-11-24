'use strict';
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { obfuscateLua } = require('./src/obfuscator');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname))); // phục vụ index.html

app.post('/api/obfuscate', async (req, res) => {
  const { source } = req.body;
  if (!source || typeof source !== 'string') {
    return res.status(400).json({ error: 'Source code không hợp lệ.' });
  }
  if (source.length > 5 * 1024 * 1024) {
    return res.status(400).json({ error: 'Source quá lớn (tối đa 5MB).' });
  }
  try {
    const obfuscated = await obfuscateLua(source, {
      maxSize: 10 * 1024 * 1024,
      timeoutMs: 30000
    });
    res.json({ obfuscated });
  } catch (err) {
    console.error('[Obfuscate Error]', err);
    const message = err.name === 'LuaToolError'
      ? `${err.message} (line ${err.line}, col ${err.column})`
      : (err.message || 'Lỗi xử lý obfuscate.');
    res.status(500).json({ error: message });
  }
});

app.listen(PORT, () => {
  console.log(`Tdev V2 backend running at http://localhost:${PORT}`);
});
