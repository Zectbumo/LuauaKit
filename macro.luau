-- One expansion per processor. All string spans and arrays use Luaua's zero-based,
-- half-open indexing. Diagnostics and source line numbers start at one.
local messages = {
  [1] = "input exceeds 65536 bytes",
  [2] = "more than 4096 input lines",
  [3] = "unexpected NUL or bare carriage return",
  [4] = "unterminated WAT string",
  [5] = "unterminated block comment",
  [6] = "identifier prefix $__pp is reserved for local labels",
  [7] = "unknown directive",
  [8] = "expected a name matching [A-Za-z_][A-Za-z_0-9]*",
  [9] = "duplicate definition or parameter",
  [10] = "expected a decimal or hexadecimal integer",
  [11] = "expected a quoted WAT string",
  [12] = "unexpected token after directive",
  [13] = "more than 128 definitions",
  [14] = "more than 8 parameters",
  [15] = "missing %end for macro",
  [16] = "only %use is allowed inside a macro",
  [17] = "unexpected %end",
  [18] = "unknown constant, string or parameter",
  [19] = "local label requires a macro expansion",
  [20] = "unknown macro",
  [21] = "wrong number of macro arguments",
  [22] = "unbalanced parentheses in macro argument",
  [23] = "recursive macro invocation",
  [24] = "macro nesting exceeds 16 calls",
  [25] = "more than 4096 macro invocations",
  [26] = "expanded arguments exceed 32768 bytes",
  [27] = "output exceeds 262144 bytes",
  [28] = "more than 8192 output lines",
}

local function createProcessor()
  local lines, output, locations = {}, {}, {}
  local definitions = {}
  local fileCount, inputBytes, outputBytes, definitionCount, calls = 0, 0, 0, 0, 0
  local frame = {indent = 0, bytes = 0, depth = 0, args = {}}
  local here, mark
  local function location()
    return {file = here.file, line = here.line, caller = frame.caller}
  end

  local function fail(code, line, column)
    if line then here = line end
    error({code = code, message = messages[code], column = column or mark + 1, location = location()}, 0)
  end

  -- Validate every fragment before expanding any directives. The host passes
  -- at most one extra byte to signal an input that exceeds the remaining space.
  local function addSource(text)
    local limit = math.min(#text, 65536 - inputBytes)
    local start, line = 0, 1
    while start < limit do
      here = {file = fileCount, line = line}
      if #lines == 4096 then fail(2, here, 1) end
      local stop = string.find(text, "[%z\r\n]", start) or limit
      stop = math.min(stop, limit)
      mark = stop - start
      if stop == limit then
        if #text > limit then fail(1) end
      elseif string.byte(text, stop) == 0 then
        fail(3)
      elseif string.byte(text, stop) == 13 then
        if stop + 1 >= limit or string.byte(text, stop + 1) ~= 10 then fail(3) end
      end
      here.text = string.sub(text, start, stop)
      table.insert(lines, here)
      start = stop + (if string.byte(text, stop) == 13 then 2 else 1)
      line += 1
    end
    if #text > limit then fail(1, {file = fileCount, line = line}, 1) end
    fileCount += 1
    inputBytes += #text
  end

  -- A token keeps its byte span so render can copy untouched text, including
  -- comments and whitespace. Expanded argument text inherits the call's mark.
  local text, pos, first, arguments = "", 0, 0, false
  local commentDepth, commentStart = 0, nil
  local function spaces()
    while string.byte(text, pos) == 32 or string.byte(text, pos) == 9 do pos += 1 end
  end

  local function token(): string?
    while true do
      spaces()
      if pos >= #text then return nil end
      local pair = string.sub(text, pos, pos + 2)
      if pair == "(;" then
        if commentDepth == 0 then commentStart = here end
        commentDepth += 1
        pos += 2
      elseif commentDepth > 0 then
        if pair == ";)" then
          commentDepth -= 1
          pos += 2
        else
          pos += 1
        end
      elseif pair == ";;" then
        pos = #text
        return nil
      else
        break
      end
    end

    first = pos
    if not arguments then mark = first end
    local c = string.byte(text, pos)
    pos += 1
    if c == 34 then
      while pos < #text do
        local byte = string.byte(text, pos)
        pos += 1
        if byte == 34 then return string.sub(text, first, pos) end
        if byte == 92 then pos += 1 end
      end
      fail(4)
    elseif c ~= 40 and c ~= 41 then
      pos = string.find(text, '[%z\1-\32"();]', pos) or #text
    end
    local word = string.sub(text, first, pos)
    if not arguments and string.sub(word, 0, 5) == "$__pp" then fail(6) end
    return word
  end

  local function checkName(name)
    if not name or not string.match(name, "^[A-Za-z_][A-Za-z_0-9]*$") then fail(8) end
    return name
  end

  local function define(kind, index)
    local name = checkName(token())
    if definitions[name] then fail(9) end
    if definitionCount == 128 then fail(13) end
    definitionCount += 1
    if kind == "%macro" then
      local body = {start = index + 1, params = {}}
      local seen = {}
      while true do
        local param = token()
        if not param then break end
        checkName(param)
        if seen[param] then fail(9) end
        if #body.params == 8 then fail(14) end
        table.insert(body.params, param)
        seen[param] = true
      end
      definitions[name] = body
      return body
    end
    local value = token()
    if kind == "%const" then
      if not value or not (string.match(value, "^[+-]?[0-9]+$") or string.match(value, "^[+-]?0x%x+$")) then
        fail(10)
      end
    elseif not value or string.byte(value, 0) ~= 34 then
      fail(11)
    end
    if token() then fail(12) end
    definitions[name] = value
    return nil
  end

  local function substitute(word)
    if string.byte(word, 1) == 46 then
      local name = checkName(string.sub(word, 2))
      if not frame.id then fail(19) end
      return "$__pp" .. frame.id .. "_" .. name
    end
    local name = checkName(string.sub(word, 1))
    local value = frame.args[name] or definitions[name]
    if not value and name == "custom" and first > 0 and string.byte(text, first - 1) == 40 then
      return word
    end
    if type(value) ~= "string" then fail(18) end
    return value
  end

  local function render(limit, code)
    local parts, start = {}, pos
    local function append(part)
      limit -= #part
      if limit < 0 then fail(code) end
      table.insert(parts, part)
    end
    while true do
      local word = token()
      if not word then break end
      if string.byte(word, 0) == 64 then
        append(string.sub(text, start, first))
        append(substitute(word))
        start = pos
      end
    end
    append(string.sub(text, start))
    return table.concat(parts)
  end

  local function emitLine()
    if #locations == 8192 then fail(28) end
    local indent = if #text == 0 then 0 else frame.indent
    if outputBytes + indent > 262144 then fail(27) end
    pos = 0
    local line = render(262144 - outputBytes - indent, 27)
    outputBytes += indent + #line + 1
    if outputBytes > 262144 then fail(27) end
    table.insert(output, string.rep(" ", indent) .. line .. "\n")
    table.insert(locations, location())
  end

  local function argument()
    local word = token()
    if not word then fail(21) end
    if word == ")" then fail(22) end
    if word ~= "(" then return word end
    local start, depth = first, 1
    while depth > 0 do
      word = token()
      if not word then fail(22) end
      if word == "(" then depth += 1 end
      if word == ")" then depth -= 1 end
    end
    return string.sub(text, start, pos)
  end

  local process
  local function invoke()
    local site, indent = here, mark
    text = render(32768 - frame.bytes, 26)
    pos, mark, arguments = 0, indent, true
    if commentDepth > 0 then fail(5) end
    local name = token()
    local body = definitions[name]
    if type(body) ~= "table" then fail(20) end
    if body.active then fail(23) end
    if frame.depth == 16 then fail(24) end
    if calls == 4096 then fail(25) end
    local args = {}
    for _, param in body.params do args[param] = argument() end
    if token() then fail(21) end
    calls += 1
    local parent = frame
    frame = {
      caller = location(), args = args, id = calls, indent = frame.indent + indent,
      bytes = frame.bytes + #text, depth = frame.depth + 1,
    }
    body.active = true
    process(body.start, body.stop)
    body.active = false
    frame, here, mark = parent, site, indent
  end

  local directives = {["%const"]=true, ["%string"]=true, ["%macro"]=true, ["%end"]=true, ["%use"]=true}
  function process(start, stop)
    local body
    for i = start, stop do
      here = lines[i]
      text, pos, mark, arguments = here.text, 0, 0, false
      local kind
      if commentDepth == 0 then
        spaces()
        if string.byte(text, pos) == 37 then
          kind = token()
          if not directives[kind] then fail(7) end
        end
      end
      if kind == "%end" then
        if not body then fail(17) end
        if token() then fail(12) end
        body.stop = i
        body = nil
      elseif body then
        -- Scan comments now, but defer substitutions until the call.
        if kind and kind ~= "%use" then fail(16) end
        while token() do end
      elseif not kind then
        emitLine()
      elseif kind == "%use" then
        invoke()
      else
        body = define(kind, i)
      end
      if kind and commentDepth > 0 then fail(5) end
      if i + 1 == stop or lines[i + 1].file ~= here.file then
        if commentDepth > 0 then fail(5, commentStart, 1) end
        if body then fail(15, lines[body.start - 1], 1) end
      end
    end
  end

  local function expand()
    process(0, #lines)
    return table.concat(output), locations
  end

  return addSource, expand
end

return createProcessor
