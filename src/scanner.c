// External scanner for tree-sitter-mssql.
//
// It lexes the block comment (`marginalia`), because T-SQL block comments
// nest -- `/* outer /* inner */ still a comment */` is one comment -- and no
// regular expression can match balanced nesting. It also checks what follows a
// sqlcmd command name, which a regular expression cannot do without consuming
// the characters it looks at: whitespace or the end of input
// (`SQLCMD_BOUNDARY`), or spaces and then an argument on the same line
// (`SQLCMD_ARGUMENT`; for `:!!`, which needs no space and may have an empty
// command, `SQLCMD_INLINE` or `SQLCMD_EMPTY`).
// Hint numbers also need lookahead so 1ROWLOCK is accepted without splitting
// a hexadecimal, decimal or exponent literal into a number and a hint.
#include "tree_sitter/parser.h"
#include <string.h>

enum TokenType {
  MARGINALIA,
  UNTERMINATED_COMMENT,
  SQLCMD_BOUNDARY,
  SQLCMD_ARGUMENT,
  SQLCMD_INLINE,
  SQLCMD_EMPTY,
  HINT_INTEGER,
  HINT_NUMERIC,
  SPACED_NOT_EQUAL,
  SPACED_LESS_EQUAL,
  SPACED_GREATER_EQUAL,
  SPACED_NOT_EQUAL_ALT,
  SPACED_NOT_LESS,
  SPACED_NOT_GREATER,
  ELSE_SEMICOLON,
  QUEUE_ACTIVATION,
  QUEUE_RETENTION,
  QUEUE_POISON,
  QUEUE_STATUS,
  QUEUE_PROCEDURE,
  QUEUE_READERS,
  TYPE_TARGET_START,
};

// Service Broker queue option names, in TokenType order from QUEUE_ACTIVATION.
static const char *const QUEUE_WORDS[] = {
  "ACTIVATION", "RETENTION", "POISON_MESSAGE_HANDLING", "STATUS", "PROCEDURE_NAME", "MAX_QUEUE_READERS",
};

void *tree_sitter_mssql_external_scanner_create(void) { return NULL; }
void tree_sitter_mssql_external_scanner_destroy(void *payload) { (void)payload; }
unsigned tree_sitter_mssql_external_scanner_serialize(void *payload, char *buffer) {
  (void)payload;
  (void)buffer;
  return 0;
}
void tree_sitter_mssql_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  (void)payload;
  (void)buffer;
  (void)length;
}

static inline bool is_space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v';
}

static inline bool at_line_end(TSLexer *lexer) {
  return lexer->eof(lexer) || lexer->lookahead == '\r' || lexer->lookahead == '\n';
}

// LocalDB 17.0.1000.7 treats controls and these Unicode spaces as operator separators.
static bool is_operator_space(int32_t c) {
  return (c >= 0 && c <= 0x20) || c == 0x85 || c == 0xa0 || c == 0x1680 ||
         (c >= 0x2000 && c <= 0x200b) || c == 0x2028 || c == 0x2029 ||
         c == 0x202f || c == 0x205f || c == 0x3000;
}

static bool is_identifier_char(int32_t c) {
  return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
         c == '_' || c == '@' || c == '#' || c == '$' || (c > 0x7f && !is_operator_space(c));
}

// Skips spaces, `--` comments, nested block comments and, with `semicolons`, `;`. False at an
// unterminated block comment or a lone `-` or `/`.
static bool skip_to_next_token(TSLexer *lexer, bool semicolons) {
  for (;;) {
    int32_t c = lexer->lookahead;
    if (!lexer->eof(lexer) && (is_operator_space(c) || (semicolons && c == ';'))) {
      lexer->advance(lexer, false);
    } else if (c == '-') {
      lexer->advance(lexer, false);
      if (lexer->lookahead != '-') return false;
      while (!lexer->eof(lexer) && lexer->lookahead != '\n') lexer->advance(lexer, false);
    } else if (c == '/') {
      lexer->advance(lexer, false);
      if (lexer->lookahead != '*') return false;
      lexer->advance(lexer, false);
      unsigned depth = 1;
      while (depth) {
        if (lexer->eof(lexer)) return false;
        c = lexer->lookahead;
        lexer->advance(lexer, false);
        if (c == '/' && lexer->lookahead == '*') {
          depth++;
          lexer->advance(lexer, false);
        } else if (c == '*' && lexer->lookahead == '/') {
          depth--;
          lexer->advance(lexer, false);
        }
      }
    } else {
      return true;
    }
  }
}

// The lookahead is a `;`. Accept it when ELSE follows, past spaces, comments
// and more `;`: that is the `;` of an `IF ... ;; ELSE` clause (see else_clause).
static bool scan_else_semicolon(TSLexer *lexer) {
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  if (!skip_to_next_token(lexer, true)) return false;
  for (const char *word = "ELSE"; *word; word++) {
    if (lexer->lookahead != *word && lexer->lookahead != *word + 32) return false;
    lexer->advance(lexer, false);
  }
  if (!lexer->eof(lexer) && is_identifier_char(lexer->lookahead)) return false;
  lexer->result_symbol = ELSE_SEMICOLON;
  return true;
}

static inline bool is_letter(int32_t c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); }

// Reads a whole word of ASCII letters, upper-cased; 0 when it is longer than `size` or another
// identifier character follows.
static unsigned read_word(TSLexer *lexer, char *word, unsigned size) {
  unsigned n = 0;
  while (is_letter(lexer->lookahead)) {
    if (n == size) return 0;
    int32_t c = lexer->lookahead;
    word[n++] = (char)(c >= 'a' ? c - 32 : c);
    lexer->advance(lexer, false);
  }
  return !lexer->eof(lexer) && is_identifier_char(lexer->lookahead) ? 0 : n;
}

static bool is_word(const char *word, unsigned n, const char *expected) {
  return n == strlen(expected) && memcmp(word, expected, n) == 0;
}

// Skips one regular, bracketed or double-quoted name part.
static bool skip_name(TSLexer *lexer) {
  int32_t c = lexer->lookahead;
  if (c == '[' || c == '"') {
    int32_t close = c == '[' ? ']' : '"';
    lexer->advance(lexer, false);
    for (bool empty = true;; empty = false) {
      if (lexer->eof(lexer)) return false;
      c = lexer->lookahead;
      lexer->advance(lexer, false);
      if (c == close) {
        if (lexer->lookahead != close) return !empty;
        lexer->advance(lexer, false);
      }
    }
  }
  if (!is_letter(c) && c != '_' && c != '#' && c != '@' && !(c > 0x7f && !is_operator_space(c))) return false;
  while (!lexer->eof(lexer) && is_identifier_char(lexer->lookahead)) lexer->advance(lexer, false);
  return c != '@';
}

// TYPE_TARGET_START: the zero-width start of a CONVERT target that has no column-and-alias reading
// (see _type_target in grammar/expressions.js). CHAR, CHARACTER, NCHAR or BINARY with VARYING and
// a `(`; NATIONAL with CHAR or CHARACTER and then `(` or VARYING; NATIONAL TEXT or DOUBLE
// PRECISION with a `(`; CONTENT or DOCUMENT with a name part and a `.`. Spaces and comments may
// separate the words, as LocalDB 17.0.1000.7 accepts (convert-targets/*-comment*). Anything else,
// such as `f(char)` or `CONVERT(char varying, 1)`, keeps its column-and-alias reading.
static bool scan_type_target(TSLexer *lexer) {
  lexer->mark_end(lexer);
  char word[9];
  unsigned n = read_word(lexer, word, sizeof word);
  if (is_word(word, n, "CONTENT") || is_word(word, n, "DOCUMENT")) {
    return skip_to_next_token(lexer, false) && skip_name(lexer) && skip_to_next_token(lexer, false) &&
           lexer->lookahead == '.';
  }
  bool national = is_word(word, n, "NATIONAL");
  bool varying = is_word(word, n, "CHAR") || is_word(word, n, "CHARACTER") ||
                 is_word(word, n, "NCHAR") || is_word(word, n, "BINARY");
  bool dbl = is_word(word, n, "DOUBLE");
  if (!national && !varying && !dbl) return false;
  if (!skip_to_next_token(lexer, false)) return false;
  n = read_word(lexer, word, sizeof word);
  bool character = is_word(word, n, "CHAR") || is_word(word, n, "CHARACTER");
  if (national ? !character && !is_word(word, n, "TEXT")
               : !is_word(word, n, dbl ? "PRECISION" : "VARYING")) {
    return false;
  }
  if (!skip_to_next_token(lexer, false)) return false;
  if (lexer->lookahead == '(') return true;
  if (!national || !character) return false;
  n = read_word(lexer, word, sizeof word);
  return is_word(word, n, "VARYING");
}

// Keep joined operators on their existing lexer path and public anonymous kinds.
static bool scan_spaced_comparison(TSLexer *lexer, const bool *valid_symbols) {
  while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
  int32_t first = lexer->lookahead;
  if (first != '!' && first != '<' && first != '>') return false;
  lexer->advance(lexer, false);
  bool separated = false;
  for (;;) {
    if (lexer->eof(lexer)) return false;
    if (is_operator_space(lexer->lookahead)) {
      separated = true;
      lexer->advance(lexer, false);
    } else if (lexer->lookahead == '/') {
      lexer->advance(lexer, false);
      if (lexer->lookahead != '*') return false;
      lexer->advance(lexer, false);
      unsigned depth = 1;
      while (depth) {
        if (lexer->eof(lexer)) return false;
        int32_t c = lexer->lookahead;
        lexer->advance(lexer, false);
        if (c == '/' && lexer->lookahead == '*') {
          depth++;
          lexer->advance(lexer, false);
        } else if (c == '*' && lexer->lookahead == '/') {
          depth--;
          lexer->advance(lexer, false);
        }
      }
      separated = true;
    } else if (lexer->lookahead == '-') {
      lexer->advance(lexer, false);
      if (lexer->lookahead != '-') return false;
      while (!at_line_end(lexer)) lexer->advance(lexer, false);
      separated = true;
    } else {
      break;
    }
  }
  if (!separated) return false;
  int32_t second = lexer->lookahead;
  enum TokenType kind;
  if (first == '!' && second == '=') kind = SPACED_NOT_EQUAL;
  else if (first == '<' && second == '=') kind = SPACED_LESS_EQUAL;
  else if (first == '>' && second == '=') kind = SPACED_GREATER_EQUAL;
  else if (first == '<' && second == '>') kind = SPACED_NOT_EQUAL_ALT;
  else if (first == '!' && second == '<') kind = SPACED_NOT_LESS;
  else if (first == '!' && second == '>') kind = SPACED_NOT_GREATER;
  else return false;
  if (!valid_symbols[kind]) return false;
  lexer->advance(lexer, false);
  lexer->mark_end(lexer);
  lexer->result_symbol = kind;
  return true;
}

bool tree_sitter_mssql_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
  (void)payload;
  // No rule accepts UNTERMINATED_COMMENT, so it is valid only during error
  // recovery, when every external token is. A zero-width token returned there
  // could be produced again at the same position, so the sqlcmd checks only run
  // during a normal parse.
  bool recovering = valid_symbols[UNTERMINATED_COMMENT];
  // Fast exit, before any of the checks below: in a normal parse, a lookahead that is neither a space nor `/`
  // can only start an external token that is valid here. The checks below would also return false for it.
  if (!recovering && !valid_symbols[SQLCMD_BOUNDARY] && !valid_symbols[SQLCMD_ARGUMENT] &&
      !valid_symbols[SQLCMD_INLINE]) {
    int32_t c = lexer->lookahead;
    if (!is_space(c) && c != '/' &&
        !(c == ';' && valid_symbols[ELSE_SEMICOLON]) &&
        !(c >= '0' && c <= '9' && (valid_symbols[HINT_INTEGER] || valid_symbols[HINT_NUMERIC])) &&
        !((c == '!' || c == '<' || c == '>') &&
          (valid_symbols[SPACED_NOT_EQUAL] || valid_symbols[SPACED_LESS_EQUAL] ||
           valid_symbols[SPACED_GREATER_EQUAL] || valid_symbols[SPACED_NOT_EQUAL_ALT] ||
           valid_symbols[SPACED_NOT_LESS] || valid_symbols[SPACED_NOT_GREATER])) &&
        !(((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) &&
          (valid_symbols[QUEUE_ACTIVATION] || valid_symbols[QUEUE_RETENTION] || valid_symbols[QUEUE_POISON] ||
           valid_symbols[QUEUE_STATUS] || valid_symbols[QUEUE_PROCEDURE] || valid_symbols[QUEUE_READERS] ||
           valid_symbols[TYPE_TARGET_START]))) {
      return false;
    }
  }
  if (valid_symbols[SQLCMD_BOUNDARY] && !recovering) {
    if (lexer->eof(lexer) || is_space(lexer->lookahead)) {
      lexer->mark_end(lexer);
      lexer->result_symbol = SQLCMD_BOUNDARY;
      return true;
    }
    // A command name followed by anything else is not a command, including
    // one followed directly by a block comment.
    return false;
  }
  // sqlcmd reads a command one line at a time, so a command's argument must be
  // on the same line as its name. The spaces before the argument are skipped
  // and the token is zero-width, so the argument token starts right after it.
  if ((valid_symbols[SQLCMD_ARGUMENT] || valid_symbols[SQLCMD_INLINE]) && !recovering) {
    bool spaced = false;
    while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
      lexer->advance(lexer, true);
      spaced = true;
    }
    if (valid_symbols[SQLCMD_INLINE]) {
      // `:!!` decides here, once, whether its command is on this line, so a
      // block comment on the next line cannot let a later check find one.
      lexer->mark_end(lexer);
      lexer->result_symbol = at_line_end(lexer) ? SQLCMD_EMPTY : SQLCMD_INLINE;
      return true;
    }
    if (spaced && !at_line_end(lexer)) {
      lexer->mark_end(lexer);
      lexer->result_symbol = SQLCMD_ARGUMENT;
      return true;
    }
    // A command that needs an argument has none on its line.
    return false;
  }
  if ((valid_symbols[HINT_INTEGER] || valid_symbols[HINT_NUMERIC]) && !recovering) {
    while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
    if (lexer->lookahead >= '0' && lexer->lookahead <= '9') {
      unsigned digits = 0;
      uint32_t value = 0;
      while (lexer->lookahead >= '0' && lexer->lookahead <= '9') {
        uint32_t digit = (uint32_t)(lexer->lookahead - '0');
        if (value > 214748364 || (value == 214748364 && digit > 7)) return false;
        value = value * 10 + digit;
        digits++;
        lexer->advance(lexer, false);
      }
      // LocalDB 17.0.1000.7: INDEX/FORCESEEK allow 11 digits; spatial allows 128.
      if (digits > (valid_symbols[HINT_INTEGER] ? 11u : 128u)) return false;
      if (lexer->lookahead == '.' || lexer->lookahead == 'e' || lexer->lookahead == 'E' ||
          (digits == 1 && value == 0 && (lexer->lookahead == 'x' || lexer->lookahead == 'X'))) {
        return false;
      }
      lexer->mark_end(lexer);
      lexer->result_symbol = valid_symbols[HINT_INTEGER] ? HINT_INTEGER : HINT_NUMERIC;
      return true;
    }
  }
  if (!recovering && (valid_symbols[SPACED_NOT_EQUAL] || valid_symbols[SPACED_LESS_EQUAL] ||
      valid_symbols[SPACED_GREATER_EQUAL] || valid_symbols[SPACED_NOT_EQUAL_ALT] ||
      valid_symbols[SPACED_NOT_LESS] || valid_symbols[SPACED_NOT_GREATER])) {
    while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
    if (lexer->lookahead == '!' || lexer->lookahead == '<' || lexer->lookahead == '>')
      return scan_spaced_comparison(lexer, valid_symbols);
  }
  if (valid_symbols[ELSE_SEMICOLON] && !recovering) {
    while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
    if (lexer->lookahead == ';') return scan_else_semicolon(lexer);
  }
  if (valid_symbols[TYPE_TARGET_START] && !recovering) {
    while (!lexer->eof(lexer) && is_operator_space(lexer->lookahead)) lexer->advance(lexer, true);
    if (is_letter(lexer->lookahead)) {
      if (!scan_type_target(lexer)) return false;
      lexer->result_symbol = TYPE_TARGET_START;
      return true;
    }
  }
  // A queue option name is the whole word, case-insensitively, as a keyword would be. Not during error
  // recovery, where the word stays an identifier.
  if (!recovering) {
    bool any = false;
    for (int k = QUEUE_ACTIVATION; k <= QUEUE_READERS; k++) any |= valid_symbols[k];
    if (any) {
      while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
      int32_t c = lexer->lookahead;
      if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
        char word[24];
        unsigned n = 0;
        while (!lexer->eof(lexer) && is_identifier_char(lexer->lookahead)) {
          c = lexer->lookahead;
          if (n < sizeof word) word[n] = (char)(c >= 'a' && c <= 'z' ? c - 32 : c < 0x80 ? c : '?');
          n++;
          lexer->advance(lexer, false);
        }
        for (int k = QUEUE_ACTIVATION; k <= QUEUE_READERS; k++) {
          const char *w = QUEUE_WORDS[k - QUEUE_ACTIVATION];
          if (valid_symbols[k] && n == strlen(w) && memcmp(word, w, n) == 0) {
            lexer->mark_end(lexer);
            lexer->result_symbol = k;
            return true;
          }
        }
        return false;
      }
    }
  }
  if (!valid_symbols[MARGINALIA]) {
    return false;
  }
  while (is_space(lexer->lookahead)) {
    lexer->advance(lexer, true);
  }
  if (lexer->lookahead != '/') {
    return false;
  }
  lexer->advance(lexer, false);
  if (lexer->lookahead != '*') {
    return false;
  }
  lexer->advance(lexer, false);

  unsigned depth = 1;
  while (depth > 0) {
    if (lexer->eof(lexer)) {
      // SQL Server rejects an unterminated comment (Msg 113, "Missing end
      // comment mark"). Consume the rest of the input once as a token no rule
      // accepts, so it becomes a single ERROR node: refusing the token instead
      // would re-lex the comment body as statements and rescan to end of input
      // from every later `/*`.
      lexer->mark_end(lexer);
      lexer->result_symbol = UNTERMINATED_COMMENT;
      return true;
    }
    if (lexer->lookahead == '/') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == '*') {
        lexer->advance(lexer, false);
        depth++;
      }
    } else if (lexer->lookahead == '*') {
      lexer->advance(lexer, false);
      if (lexer->lookahead == '/') {
        lexer->advance(lexer, false);
        depth--;
      }
    } else {
      lexer->advance(lexer, false);
    }
  }
  lexer->mark_end(lexer);
  lexer->result_symbol = MARGINALIA;
  return true;
}
