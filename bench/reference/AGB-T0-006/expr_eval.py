"""Arithmetic expression evaluator (AGB-T0-006 reference). stdlib only.

Pinned semantics: + - * /, parentheses, unary minus, exponentiation written
as `^` or `**` (both mean power, right-associative), the functions
sin/cos/sqrt/log (math module) and min/max (exactly two arguments), and
variable lookup (case-sensitive). Whitespace is ignored; implicit
multiplication is not supported; eval()/exec() are not used. ValueError is
raised on unknown names, malformed expressions, unbalanced parentheses,
wrong function arity, and division by zero.
"""

import math

_FUNCTIONS = {
    "sin": (1, math.sin),
    "cos": (1, math.cos),
    "sqrt": (1, math.sqrt),
    "log": (1, math.log),
    "min": (2, min),
    "max": (2, max),
}


def _tokenize(expr):
    tokens = []
    i = 0
    while i < len(expr):
        ch = expr[i]
        if ch.isspace():
            i += 1
        elif ch.isdigit():
            j = i
            while j < len(expr) and expr[j].isdigit():
                j += 1
            if j + 1 < len(expr) and expr[j] == "." and expr[j + 1].isdigit():
                j += 1
                while j < len(expr) and expr[j].isdigit():
                    j += 1
            text = expr[i:j]
            tokens.append(float(text) if "." in text else int(text))
            i = j
        elif ch.isalpha() or ch == "_":
            j = i
            while j < len(expr) and (expr[j].isalnum() or expr[j] == "_"):
                j += 1
            tokens.append(expr[i:j])
            i = j
        elif expr.startswith("**", i):
            tokens.append("**")
            i += 2
        elif ch in "+-*/^(),":
            tokens.append(ch)
            i += 1
        else:
            raise ValueError(f"unexpected character: {ch!r}")
    return tokens


class _Parser:
    def __init__(self, tokens, variables):
        self.tokens = tokens
        self.pos = 0
        self.variables = variables

    def peek(self):
        return self.tokens[self.pos] if self.pos < len(self.tokens) else None

    def take(self):
        token = self.peek()
        self.pos += 1
        return token

    def parse_expression(self):
        value = self.parse_term()
        while self.peek() in ("+", "-"):
            op = self.take()
            rhs = self.parse_term()
            value = value + rhs if op == "+" else value - rhs
        return value

    def parse_term(self):
        value = self.parse_unary()
        while self.peek() in ("*", "/"):
            op = self.take()
            rhs = self.parse_unary()
            if op == "*":
                value = value * rhs
            else:
                if rhs == 0:
                    raise ValueError("division by zero")
                value = value / rhs
        return value

    def parse_unary(self):
        if self.peek() == "-":
            self.take()
            return -self.parse_unary()
        return self.parse_power()

    def parse_power(self):
        base = self.parse_primary()
        if self.peek() in ("^", "**"):
            self.take()
            try:
                return base ** self.parse_unary()
            except ZeroDivisionError:
                raise ValueError("division by zero") from None
        return base

    def parse_primary(self):
        token = self.peek()
        if token is None:
            raise ValueError("unexpected end of expression")
        if token == "(":
            self.take()
            value = self.parse_expression()
            if self.peek() != ")":
                raise ValueError("unbalanced parentheses")
            self.take()
            return value
        if isinstance(token, (int, float)):
            self.take()
            return token
        if isinstance(token, str):
            self.take()
            if self.peek() == "(":
                self.take()
                args = [self.parse_expression()]
                while self.peek() == ",":
                    self.take()
                    args.append(self.parse_expression())
                if self.peek() != ")":
                    raise ValueError("unbalanced parentheses")
                self.take()
                return self._call_function(token, args)
            if token not in self.variables:
                raise ValueError(f"unknown name: {token}")
            return self.variables[token]
        raise ValueError(f"unexpected token: {token!r}")

    def _call_function(self, name, args):
        if name not in _FUNCTIONS:
            raise ValueError(f"unknown function: {name}")
        arity, fn = _FUNCTIONS[name]
        if len(args) != arity:
            raise ValueError(f"{name} expects {arity} argument(s), got {len(args)}")
        return fn(*args)


def evaluate(expr, variables=None):
    parser = _Parser(_tokenize(expr), dict(variables) if variables else {})
    value = parser.parse_expression()
    if parser.peek() is not None:
        raise ValueError("unexpected trailing input")
    return float(value)
