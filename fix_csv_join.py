with open('src/app/api/data-export/route.ts', 'r') as f:
    content = f.read()

# The file has a broken string pattern:
# join('\n
# ')
# This appears in the content as: join('\n' + '\n' + ')
# We need to replace with: join('\r\n')

# Find the exact broken pattern
# It's: join('\n  (newline)  ')
# In the content, this is the characters: j o i n ( ' \n \n ' )
# Actually it's: join('\n  (literal newline)  ')
# The pattern in the file is: join('\n\n') where the two \n are literal newlines

# Let's find the exact bytes
idx = content.find("join('\n\n')")
if idx == -1:
    # Try with the actual characters
    # The pattern is: join('  (then literal newline)  (then literal newline)  ')
    # In the content string, this would be: "join('\n\n')" but with actual newlines
    pass

# Let's do a more direct approach - find the line with "const csv =" and fix the next few lines
lines = content.split('\n')
for i, line in enumerate(lines):
    if 'const csv =' in line:
        print(f'Found at line {i}: {repr(line)}')
        # The next two lines are the broken parts
        # Replace this line and remove the next two
        lines[i] = "    const csv = '\\uFEFF' + rows.map((r) => r.map(escapeCsvField).join(',')).join('\\r\\n')"
        del lines[i+1]
        del lines[i+1]
        break

content = '\n'.join(lines)

with open('src/app/api/data-export/route.ts', 'w') as f:
    f.write(content)

print('Fixed via line-based approach')