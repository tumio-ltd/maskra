/**
 * Double-Array Trie (DATrie) State Machine (WP-106.2)
 * High-performance string dictionary matching with O(k) prefix search time
 * Memory footprint strictly optimized for Node.js (<12MB for large gazetteers).
 * @module maskra/core/pii/gazetteers/double-array-trie
 */

/**
 * Match result from Double-Array Trie common prefix search
 */
export interface TrieMatch {
  word: string;
  value: number;
  start: number;
  end: number;
}

/**
 * Pure TypeScript Double-Array Trie implementation (base & check arrays)
 */
export class DoubleArrayTrie {
  private base: Int32Array;
  private check: Int32Array;
  private valueArray: Int32Array;
  private charToCode: Map<string, number>;
  private codeToChar: string[];
  private size: number;

  public constructor() {
    this.size = 65536;
    this.base = new Int32Array(this.size);
    this.check = new Int32Array(this.size);
    this.valueArray = new Int32Array(this.size);
    this.valueArray.fill(-1);
    this.charToCode = new Map<string, number>();
    this.codeToChar = ['\0'];
  }

  /**
   * Encodes a character to a compact 1-based integer code
   */
  private getCharCode(ch: string): number {
    let code = this.charToCode.get(ch);
    if (code === undefined) {
      code = this.codeToChar.length;
      this.charToCode.set(ch, code);
      this.codeToChar.push(ch);
    }
    return code;
  }

  /**
   * Expands the internal base, check, and value arrays when state exceeds capacity
   */
  private resize(minCapacity: number): void {
    let newCapacity = this.size * 2;
    while (newCapacity <= minCapacity) {
      newCapacity *= 2;
    }

    const newBase = new Int32Array(newCapacity);
    const newCheck = new Int32Array(newCapacity);
    const newValue = new Int32Array(newCapacity);
    newValue.fill(-1);

    newBase.set(this.base);
    newCheck.set(this.check);
    newValue.set(this.valueArray);

    this.base = newBase;
    this.check = newCheck;
    this.valueArray = newValue;
    this.size = newCapacity;
  }

  /**
   * Builds the Double-Array Trie from a dictionary of keys and optional values.
   * @param entries Array of words or [word, value] pairs
   */
  public build(entries: Array<string | [string, number]>): this {
    // 1. Normalize and deduplicate entries sorted lexicographically
    const normalized: Array<[string, number]> = [];
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (typeof item === 'string') {
        normalized.push([item, i]);
      } else if (item && item[0]) {
        normalized.push([item[0], item[1] ?? i]);
      }
    }

    normalized.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    // Dedup identical keys (keeping latest)
    const unique: Array<[string, number]> = [];
    for (let i = 0; i < normalized.length; i++) {
      const curr = normalized[i]!;
      if (unique.length > 0 && unique[unique.length - 1]![0] === curr[0]) {
        unique[unique.length - 1] = curr;
      } else {
        unique.push(curr);
      }
    }

    // 2. Pre-assign character codes
    for (const [key] of unique) {
      for (let j = 0; j < key.length; j++) {
        this.getCharCode(key.charAt(j));
      }
    }

    // 3. Recursive construction
    // Root state is at index 1
    this.base[1] = 1;
    this.check[1] = 0;

    this.constructSubtree(1, unique, 0, 0, unique.length);

    return this;
  }

  /**
   * Helper constructing sub-branches from state `parentState` for keys matching prefix length `depth`
   */
  private constructSubtree(
    parentState: number,
    keys: Array<[string, number]>,
    depth: number,
    left: number,
    right: number
  ): void {
    if (left >= right) {
      return;
    }

    // Identify all sibling transitions from depth
    // Code 0 is used for terminal character '\0' (end of word)
    const branches: Array<{
      code: number;
      char: string;
      value?: number;
      childLeft: number;
      childRight: number;
    }> = [];

    let i = left;
    while (i < right) {
      const [key, val] = keys[i]!;
      if (depth === key.length) {
        // Terminal transition
        branches.push({
          code: 0,
          char: '\0',
          value: val,
          childLeft: i,
          childRight: i + 1,
        });
        i++;
      } else {
        const ch = key.charAt(depth);
        const code = this.getCharCode(ch);
        const childLeft = i;
        while (i < right) {
          const nextKey = keys[i]![0];
          if (depth < nextKey.length && nextKey.charAt(depth) === ch) {
            i++;
          } else {
            break;
          }
        }
        branches.push({
          code,
          char: ch,
          childLeft,
          childRight: i,
        });
      }
    }

    // Find suitable base `b` such that check[b + code] === 0 for all branch codes
    let b = 1;
    let found = false;

    while (!found) {
      found = true;
      for (const branch of branches) {
        const nextState = b + branch.code;
        if (nextState >= this.size) {
          this.resize(nextState);
        }
        if (this.check[nextState] !== 0) {
          found = false;
          b++;
          break;
        }
      }
    }

    // Allocate transitions
    this.base[parentState] = b;
    for (const branch of branches) {
      const nextState = b + branch.code;
      this.check[nextState] = parentState;
      if (branch.code === 0 && branch.value !== undefined) {
        this.valueArray[nextState] = branch.value;
      }
    }

    // Recurse for each non-terminal child branch
    for (const branch of branches) {
      if (branch.code !== 0) {
        const nextState = b + branch.code;
        this.constructSubtree(
          nextState,
          keys,
          depth + 1,
          branch.childLeft,
          branch.childRight
        );
      }
    }
  }

  /**
   * Tests whether an exact word exists in the Trie
   * @param word Target string to search
   * @returns Associated value if exists; -1 if not found
   */
  public exactMatch(word: string): number {
    let state = 1; // Root state
    for (let i = 0; i < word.length; i++) {
      const ch = word.charAt(i);
      const code = this.charToCode.get(ch);
      if (code === undefined) {
        return -1;
      }
      const nextState = this.base[state]! + code;
      if (nextState >= this.size || this.check[nextState] !== state) {
        return -1;
      }
      state = nextState;
    }

    // Check terminal transition (code 0)
    const terminalState = this.base[state]! + 0;
    if (terminalState < this.size && this.check[terminalState] === state) {
      return this.valueArray[terminalState] ?? -1;
    }

    return -1;
  }

  /**
   * Searches for all prefixes of `text.slice(offset)` that match a word in the dictionary
   * @param text The input text string
   * @param offset Starting character offset in text
   * @returns Array of matches with start/end offsets and values
   */
  public commonPrefixSearch(text: string, offset = 0): TrieMatch[] {
    const matches: TrieMatch[] = [];
    let state = 1;

    for (let i = offset; i < text.length; i++) {
      const ch = text.charAt(i);
      const code = this.charToCode.get(ch);
      if (code === undefined) {
        break;
      }

      const nextState = this.base[state]! + code;
      if (nextState >= this.size || this.check[nextState] !== state) {
        break;
      }

      state = nextState;

      // Check if current prefix is a complete word
      const termState = this.base[state]! + 0;
      if (termState < this.size && this.check[termState] === state) {
        const val = this.valueArray[termState] ?? 0;
        const end = i + 1;
        matches.push({
          word: text.slice(offset, end),
          value: val,
          start: offset,
          end,
        });
      }
    }

    return matches;
  }

  /**
   * Returns the longest prefix match for `text.slice(offset)`
   * @param text The input text string
   * @param offset Starting character offset in text
   */
  public longestPrefixSearch(text: string, offset = 0): TrieMatch | null {
    const matches = this.commonPrefixSearch(text, offset);
    if (matches.length === 0) {
      return null;
    }
    return matches[matches.length - 1] ?? null;
  }

  /**
   * Scans a full text string and extracts all matching dictionary words using greedy longest match
   * @param text Full OCR line or document text
   * @returns Array of non-overlapping TrieMatch objects
   */
  public scanLongestMatches(text: string): TrieMatch[] {
    const results: TrieMatch[] = [];
    let i = 0;

    while (i < text.length) {
      const match = this.longestPrefixSearch(text, i);
      if (match) {
        results.push(match);
        i = match.end; // Jump past matched word
      } else {
        i++;
      }
    }

    return results;
  }

  /**
   * Computes approximate heap memory allocated by the Double-Array Trie in bytes
   */
  public getMemoryUsageBytes(): number {
    return (
      this.base.byteLength +
      this.check.byteLength +
      this.valueArray.byteLength +
      this.charToCode.size * 32
    );
  }
}
