with open('src/lib/reports-csv.ts', 'r') as f:
    content = f.read()

# The file has literal newlines in the regex: /["\n\n]/
# Replace with proper escape sequences: /["\n\r]/
# Find the exact position
idx = content.find('/["\n\n]/')
if idx != -1:
    # Replace the two literal newlines with \n and \r escape sequences
    # The pattern is 10 chars: /["\n\n]/
    # We want to keep /[" and ]/ and replace \n\n with \n\r
    content = content[:idx+3] + '\\n\\r' + content[idx+5:]
    with open('src/lib/reports-csv.ts', 'w') as f:
        f.write(content)
    print('Fixed at position', idx)
else:
    print('Pattern not found')