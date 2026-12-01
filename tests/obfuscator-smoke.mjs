import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua } from '../obfuscator.js';

const luaBin = process.env.LUA_BIN || 'lua5.1';

const parserRegressionCases = [
  {
    name: 'roblox-gui-property-or-sequence',
    language: 'luau',
    source: [
      'local WHITE = {}',
      'local Enum = { Font = { Gotham = {} }, TextXAlignment = { Left = {} } }',
      'local function addText(parent, text, size, font, color)',
      '  local label = {}',
      '  label.TextSize = size; label.Font = font or Enum.Font.Gotham; label.TextColor3 = color or WHITE',
      '  label.TextXAlignment = Enum.TextXAlignment.Left; label.Active = false; label.Parent = parent; return label',
      'end',
      'return addText({}, "title", 12)'
    ].join('\n')
  }
];

for (const testCase of parserRegressionCases) {
  await assert.doesNotReject(
    () => obfuscateLua(testCase.source, { language: testCase.language }),
    testCase.name + ': parser must accept chained property assignments and or expressions'
  );
}

const botSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
assert.equal((botSource.match(/\.setName\('obfuscate'\)/g) || []).length, 1, 'there must be exactly one /obfuscate command');
assert.ok(!botSource.includes('.addSubcommand('), 'the /obfuscate command must not use subcommands');
assert.ok(!botSource.includes(".setName('mode')"), 'the /obfuscate command must not expose a mode field');
assert.ok(botSource.includes(".setName('option')"), 'the command must expose one choice field');
assert.ok(botSource.includes("{ name: 'Upload File', value: 'file' }"), 'Upload File choice missing');
assert.ok(botSource.includes("{ name: 'Input Code', value: 'input' }"), 'Input Code choice missing');
assert.ok(botSource.includes('interaction.showModal(createInputModal())'), 'Input Code must open a modal');
assert.ok(botSource.includes("interaction.options.getString('option', true)"), 'choice must be required');

const cases = [
  {
    name: 'plain-lua',
    source: 'print("hello")',
    expected: 'hello',
    language: 'auto'
  },
  {
    name: 'symbols-and-strings',
    source: 'local value = "@#$%^&*()-_=+[]{}|;:,.<>/?~"; print(value)',
    expected: '@#$%^&*()-_=+[]{}|;:,.<>/?~',
    language: 'auto'
  },
  {
    name: 'luau-type-annotation',
    source: '--!strict\nlocal answer: number = 42\nprint(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'table-and-arithmetic',
    source: 'local values = { left = 19, right = 23 }; print(values.left + values.right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'lua53-bitwise-and-floor-division',
    source: 'local value = (29 // 5) + (7 & 3); print(value)',
    expected: '8',
    language: 'auto'
  },
  {
    name: 'lua54-const-local',
    source: 'local answer<const> = 42; print(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luajit-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'luajit'
  },
  {
    name: 'lua55-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'lua55'
  },
  {
    name: 'roblox-getservice-style',
    source: '--!strict\nlocal game = {}\nfunction game:GetService(name: string)\n  return { Name = name }\nend\nlocal service = game:GetService("Players")\nprint(service.Name)',
    expected: 'Players',
    language: 'luau'
  },
  {
    name: 'nested-closure-upvalue',
    source: 'local function build(base) local total = base; return function(delta) total = total + delta; return total end end; local add = build(19); print(add(23))',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'numeric-for-loop',
    source: 'local sum = 0; for i = 1, 5 do sum = sum + i end; print(sum)',
    expected: '15',
    language: 'auto'
  },
  {
    name: 'vararg-and-multiple-results',
    source: 'local function values(...) local a,b,c = ...; return a,b,c end; local a,b,c = values("alpha", 7, true); print(a,b,c)',
    expected: 'alpha\t7\ttrue',
    language: 'auto'
  },
  {
    name: 'unicode-string',
    source: 'print("Xin chào 🌌")',
    expected: 'Xin chào 🌌',
    language: 'auto'
  },
  {
    name: 'nested-table-access',
    source: 'local data = { nested = { answer = 42 } }; print(data.nested.answer)',
    expected: '42',
    language: 'auto'
  }
];


const parserContextRegression = [
  'repeat task.wait() until game:IsLoaded()',
  'local Players = game:GetService("Players")',
  'local LocalPlayer = Players.LocalPlayer',
  'if getgenv()._CleanupFns then',
  '  for i = #getgenv()._CleanupFns, 1, -1 do pcall(function() getgenv()._CleanupFns[i]() end) end',
  'end',
  'getgenv()._CleanupFns = {}',
  'local function addCleanup(fn) table.insert(getgenv()._CleanupFns, fn) end',
  'do',
  '  local char = LocalPlayer.Character',
  '  if char then',
  '    for _, obj in ipairs(char:GetDescendants()) do',
  '      if obj:IsA("BodyPosition") or obj:IsA("BodyVelocity") or obj:IsA("BodyGyro") or obj:IsA("BodyAngularVelocity") or obj:IsA("LinearVelocity") or obj:IsA("AlignOrientation") then',
  '        pcall(function() obj:Destroy() end)',
  '      end',
  '    end',
  '    local hum = char:FindFirstChildOfClass("Humanoid")',
  '    if hum then',
  '      pcall(function() hum.PlatformStand = false; hum.WalkSpeed = 16; hum.JumpPower = 50; hum.AutoRotate = true; hum:ChangeState(Enum.HumanoidStateType.GettingUp) end)',
  '    end',
  '    if char:FindFirstChild("Animate") then pcall(function() char.Animate.Disabled = false end) end',
  '  end',
  '  for _, obj in ipairs(workspace:GetChildren()) do',
  '    if obj.Name == "_ThoAirWalk" or obj.Name == "_ThoFlyAtt" then pcall(function() obj:Destroy() end) end',
  '  end',
  'end',
  'local function tween(object, time, properties)',
  '  local t = TweenService:Create(object, TweenInfo.new(time or 0.18, Enum.EasingStyle.Quart, Enum.EasingDirection.Out), properties)',
  '  t:Play(); return t',
  'end',
  'local function addCorner(parent, radius)',
  '  local c = Instance.new("UICorner"); c.CornerRadius = UDim.new(0, radius); c.Parent = parent; return c',
  'end',
  'local function addStroke(parent, color, transparency, thickness)',
  '  local stroke = Instance.new("UIStroke"); stroke.Color = color; stroke.Transparency = transparency or 0',
  '  stroke.Thickness = thickness or 1; stroke.Parent = parent; return stroke',
  'end',
  'local function addText(parent, text, size, font, color)',
  '  local label = Instance.new("TextLabel"); label.BackgroundTransparency = 1; label.Text = text',
  '  label.TextSize = size; label.Font = font or Enum.Font.Gotham; label.TextColor3 = color or WHITE',
  '  label.TextXAlignment = Enum.TextXAlignment.Left; label.Active = false; label.Parent = parent; return label',
  'end'
].join('\n');

await assert.doesNotReject(
  () => obfuscateLua(parserContextRegression, { language: 'luau' }),
  'roblox-script-opening-context: cleanup and GUI helper block must parse'
);


const exactGuiHelperRegression = [
  'local WHITE = {}',
  'local BLUE_1 = {}',
  'local TweenService = {}',
  'local TweenInfo = {}',
  'local Enum = { EasingStyle = { Quart = {} }, EasingDirection = { Out = {} }, Font = { Gotham = {}, GothamBold = {}, GothamMedium = {}, GothamSemibold = {} }, TextXAlignment = { Left = {} } }',
  'local Instance = {}',
  'local UDim = {}',
  'local function tween(object, time, properties)',
  '  local t = TweenService:Create(object, TweenInfo.new(time or 0.18, Enum.EasingStyle.Quart, Enum.EasingDirection.Out), properties)',
  '  t:Play(); return t',
  'end',
  'local function addCorner(parent, radius)',
  '  local c = Instance.new("UICorner"); c.CornerRadius = UDim.new(0, radius); c.Parent = parent; return c',
  'end',
  'local function addStroke(parent, color, transparency, thickness)',
  '  local stroke = Instance.new("UIStroke"); stroke.Color = color; stroke.Transparency = transparency or 0',
  '  stroke.Thickness = thickness or 1; stroke.Parent = parent; return stroke',
  'end',
  'local function addText(parent, text, size, font, color)',
  '  local label = Instance.new("TextLabel"); label.BackgroundTransparency = 1; label.Text = text',
  '  label.TextSize = size; label.Font = font or Enum.Font.Gotham; label.TextColor3 = color or WHITE',
  '  label.TextXAlignment = Enum.TextXAlignment.Left; label.Active = false; label.Parent = parent; return label',
  'end'
].join('\n');

await assert.doesNotReject(
  () => obfuscateLua(exactGuiHelperRegression, { language: 'luau' }),
  'roblox-exact-gui-helper: exact addText helper statements must parse'
);


const fullOpeningPrefixRegression = [
  'local SCRIPT_BUILD = "2026-11-29-#28"',
  'local AUTORUN_URL = "https://example.invalid/script.lua"',
  'repeat task.wait() until game:IsLoaded()',
  'local Players = game:GetService("Players")',
  'local TweenService = game:GetService("TweenService")',
  'local UserInputService = game:GetService("UserInputService")',
  'local RunService = game:GetService("RunService")',
  'local TeleportService = game:GetService("TeleportService")',
  'local HttpService = game:GetService("HttpService")',
  'local Lighting = game:GetService("Lighting")',
  'local SoundService = game:GetService("SoundService")',
  'local LocalPlayer = Players.LocalPlayer',
  'local PlayerGui = LocalPlayer:WaitForChild("PlayerGui")',
  'if getgenv()._ThoCleanupFns then',
  '  for i = #getgenv()._ThoCleanupFns, 1, -1 do pcall(getgenv()._ThoCleanupFns[i]) end',
  'end',
  'getgenv()._ThoCleanupFns = {}',
  'local function addCleanup(fn) table.insert(getgenv()._ThoCleanupFns, fn) end',
  'do',
  '  local char = LocalPlayer.Character',
  '  if char then',
  '    for _, obj in ipairs(char:GetDescendants()) do',
  '      if obj:IsA("BodyPosition") or obj:IsA("BodyVelocity") or obj:IsA("BodyGyro")',
  '        or obj:IsA("BodyAngularVelocity") or obj:IsA("LinearVelocity") or obj:IsA("AlignOrientation") then',
  '        pcall(function() obj:Destroy() end)',
  '      end',
  '    end',
  '    local hum = char:FindFirstChildOfClass("Humanoid")',
  '    if hum then',
  '      pcall(function()',
  '        hum.PlatformStand = false; hum.WalkSpeed = 16; hum.JumpPower = 50',
  '        hum.AutoRotate = true; hum:ChangeState(Enum.HumanoidStateType.GettingUp)',
  '      end)',
  '    end',
  '    if char:FindFirstChild("Animate") then pcall(function() char.Animate.Disabled = false end) end',
  '  end',
  '  for _, obj in ipairs(workspace:GetChildren()) do',
  '    if obj.Name == "_ThoAirWalk" or obj.Name == "_ThoFlyAtt" then pcall(function() obj:Destroy() end) end',
  '  end',
  'end',
  'local GUI_NAME = "ThoScript"',
  'local BLUE_1 = Color3.fromRGB(7, 18, 38)',
  'local BLUE_3 = Color3.fromRGB(15, 48, 98)',
  'local BLUE_4 = Color3.fromRGB(20, 91, 170)',
  'local BLUE_5 = Color3.fromRGB(0, 170, 255)',
  'local WHITE = Color3.fromRGB(235, 245, 255)',
  'local MUTED = Color3.fromRGB(145, 170, 200)',
  'local GREEN = Color3.fromRGB(40, 220, 140)',
  'local RED = Color3.fromRGB(255, 80, 95)',
  'local old = PlayerGui:FindFirstChild(GUI_NAME)',
  'if old then old:Destroy() end',
  'local oldFloat = PlayerGui:FindFirstChild(GUI_NAME .. "_Float")',
  'if oldFloat then oldFloat:Destroy() end',
  'local function tween(object, time, properties)',
  '  local t = TweenService:Create(object, TweenInfo.new(time or 0.18, Enum.EasingStyle.Quart, Enum.EasingDirection.Out), properties)',
  '  t:Play(); return t',
  'end',
  'local function addCorner(parent, radius)',
  '  local c = Instance.new("UICorner"); c.CornerRadius = UDim.new(0, radius); c.Parent = parent; return c',
  'end',
  'local function addStroke(parent, color, transparency, thickness)',
  '  local stroke = Instance.new("UIStroke"); stroke.Color = color; stroke.Transparency = transparency or 0',
  '  stroke.Thickness = thickness or 1; stroke.Parent = parent; return stroke',
  'end',
  'local function addText(parent, text, size, font, color)',
  '  local label = Instance.new("TextLabel"); label.BackgroundTransparency = 1; label.Text = text',
  '  label.TextSize = size; label.Font = font or Enum.Font.Gotham; label.TextColor3 = color or WHITE',
  '  label.TextXAlignment = Enum.TextXAlignment.Left; label.Active = false; label.Parent = parent; return label',
  'end'
].join('\n');

await assert.doesNotReject(
  () => obfuscateLua(fullOpeningPrefixRegression, { language: 'luau' }),
  'roblox-full-opening-prefix: source structure through addText must parse'
);


if (luaBin === 'lua5.1') {
  const reproUrl = 'https://raw.githubusercontent.com/thodev-212/thohub/a0861f379c4e99f62a3ae8f20092fd1fa9f7c2f2/script.lua';
  const response = await fetch(reproUrl);
  assert.ok(response.ok, 'Could not retrieve the pinned public Roblox regression source');
  const robloxSource = await response.text();
  assert.ok(robloxSource.length > 100000, 'Pinned Roblox regression source is unexpectedly short');

  for (const language of ['auto', 'luau']) {
    try {
      await obfuscateLua(robloxSource, { language, runtimeProtection: true });
      process.stdout.write('PASS full-roblox-script parser ' + language + '\\n');
    } catch (error) {
      process.stderr.write('Full Roblox script parser failed in ' + language + ': ' + (error && error.message) + '\\n');
      throw error;
    }
  }
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'tdev-vm-smoke-'));

try {
  for (const testCase of cases) {
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    // Keep this exact header in sync with the branded output generated by obfuscator.js.
    assert.equal(outputLines[0], '-- Obfuscator by thodev 1.0 [[https://discord.gg/66wjMuwqYq](https://discord.gg/66wjMuwqYq)]', testCase.name + ': incorrect output header');
    assert.ok(outputLines[1].startsWith('return (function('), testCase.name + ': nested closure bootstrap missing');
    assert.ok(/end\)\(\s*\(\s*""\s*\)\.byte\s*,\s*\(\s*""\s*\)\.char\s*,\s*\(\s*""\s*\)\.sub\s*,\s*getfenv\s*,\s*loadstring\s*,\s*load\s*,\s*\.\.\.\s*\)/.test(outputLines[1]), testCase.name + ': bootstrap primitives were not passed through closure parameters');
    assert.ok(!/local\s+\w+\s*=\s*\("".*?\)\.(?:byte|char|sub)/.test(output), testCase.name + ': primitive accessor was assigned directly at bootstrap start');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(output), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"][0-9a-f]{48,}['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
