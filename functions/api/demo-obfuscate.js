import { obfuscateLua } from '../_lib/obfuscator.js';

const DEMO_SOURCE = "local function clamp(value, minimum, maximum)\n    if value < minimum then return minimum end\n    if value > maximum then return maximum end\n    return value\nend\n\nlocal function average(values)\n    local total = 0\n    for index = 1, #values do\n        total = total + values[index]\n    end\n    if #values == 0 then return 0 end\n    return total / #values\nend\n\nlocal function makeCounter(start)\n    local current = start\n    return function(step)\n        current = current + step\n        return current\n    end\nend\n\nlocal inventory = {\n    {name = \"Notebook\", price = 18, stock = 12},\n    {name = \"Pencil\", price = 3, stock = 40},\n    {name = \"Backpack\", price = 32, stock = 7},\n    {name = \"Ruler\", price = 5, stock = 16}\n}\n\nlocal totalItems = 0\nlocal totalValue = 0\nlocal names = {}\nfor index, item in ipairs(inventory) do\n    totalItems = totalItems + item.stock\n    totalValue = totalValue + item.price * item.stock\n    names[index] = item.name\nend\n\nlocal stepCounter = makeCounter(0)\nlocal recentTotal = 0\nfor index = 1, 5 do\n    recentTotal = stepCounter(index)\nend\n\nlocal discountRate = 0.10\nlocal discountedValue = clamp(totalValue * (1 - discountRate), 0, totalValue)\nlocal report = {\n    itemCount = #inventory,\n    units = totalItems,\n    averagePrice = average({18, 3, 32, 5}),\n    fullValue = totalValue,\n    discountedValue = discountedValue\n}\n\nprint(\"Inventory report\")\nfor key, value in pairs(report) do\n    print(key, value)\nend\nprint(\"Products: \" .. table.concat(names, \", \"))\nprint(\"Counter result: \" .. recentTotal)";

export function onRequestGet({ request }) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const fetchSite = request.headers.get('sec-fetch-site');
  if ((origin && origin !== url.origin) || fetchSite === 'cross-site') return json({ error: 'Request origin rejected.' }, 403);
  try {
    const obfuscated = obfuscateLua(DEMO_SOURCE);
    if (typeof obfuscated !== 'string' || !obfuscated) return json({ error: 'Không tạo được output xem trước.' }, 500);
    return json({ obfuscated });
  } catch (error) {
    const message = error && error.name === 'LuaToolError' ? `${error.message} (line ${error.line}, col ${error.column})` : 'Preview tạm thời không khả dụng.';
    return json({ error: message }, 400);
  }
}
export function onRequestPost() { return json({ error: 'Request method not available.' }, 405); }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin' } }); }
