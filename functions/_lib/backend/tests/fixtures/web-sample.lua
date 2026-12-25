-- Basic example for testing
local Stream = {}
Stream.__index = Stream

function Stream.new(initial)
    return setmetatable({ buffer = initial and { tostring(initial) } or {} }, Stream)
end

function Stream.__concat(self, value)
    table.insert(self.buffer, tostring(value))
    return self
end

function Stream:__call(separator)
    return table.concat(self.buffer, separator or "")
end

local function wordIterator(list)
    local index = 0
    return function()
        index = index + 1
        return list[index]
    end
end

local function buildPipeline(words)
    return coroutine.wrap(function()
        local pipeline = Stream.new()
        for word in wordIterator(words) do
            pipeline = pipeline .. word
            coroutine.yield(word)
        end
        coroutine.yield(pipeline(" ")) -- Gọi đối tượng như một hàm qua __call
    end)
end

local tokens = { "Obfuscation", "In", "thodev.site" }
local nextStep = buildPipeline(tokens)

local finalResult
while true do
    local output = nextStep()
    if not output then break end
    finalResult = output
end

print(finalResult)
