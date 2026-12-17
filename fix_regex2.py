with open('src/lib/reports-csv.ts', 'r') as f:
    content = f.read()

# The file has: /[\",\n\n]/  (two literal newlines in the character class)
# Need to replace with: /[",\n\r]/  (where \n and \r are escape sequences)

# Find the exact position
idx = content.find('if (/[\",\n\n]/.test(str))')
if idx == -1:
    print('Pattern not found')
else:
    print(f'Found at {idx}')
    # Replace the two literal newlines (positions idx+6 and idx+7 in the pattern)
    # The pattern is: if (/["\n\n]/.test(str))
    # We want: if (/["\n\r]/.test(str))
    # In the content, it's: /[\",\n\n]/
    # The two newlines are at idx+5 and idx+6 relative to the start of the regex
    # Actually let's just do a string replace on the exact substring
    old_substring = '/[\",\n\n]/'
    new_substring = '/[\\",\\n\\r]/'
    if old_substring in content:
        content = content.replace(old_substring, new_substring)
        with open('src/lib/reports-csv.ts', 'w') as f:
            f.write(content)
        print('Fixed successfully')
    else:
        print('Substring not found in content')

print('Done')