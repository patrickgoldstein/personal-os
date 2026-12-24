"""Local, bounded deterministic arithmetic checking. No eval or symbolic execution."""
import ast
import re
from fractions import Fraction
from decimal import Decimal, InvalidOperation

def number(text):
    text=text.strip().replace("−","-").replace("×","*").replace("÷","/").replace("^","**")
    if len(text)>160 or not re.fullmatch(r"[0-9eE.()+*/\- \t]+",text):
        raise ValueError("Unsupported expression")
    tree=ast.parse(text,mode="eval")
    if sum(1 for _ in ast.walk(tree))>48: raise ValueError("Expression too complex")
    def bounded(v):
        if v.numerator.bit_length()>512 or v.denominator.bit_length()>512:
            raise ValueError("Number too large")
        return v
    def visit(n):
        if isinstance(n,ast.Constant) and type(n.value) in (int,float):
            literal=ast.get_source_segment(text,n)
            d=Decimal(literal)
            if not d.is_finite() or abs(d.adjusted())>100: raise ValueError("Number too large")
            return bounded(Fraction(d))
        if isinstance(n,ast.UnaryOp) and isinstance(n.op,(ast.UAdd,ast.USub)):
            v=visit(n.operand)
            return v if isinstance(n.op,ast.UAdd) else -v
        if isinstance(n,ast.BinOp):
            a,b=visit(n.left),visit(n.right)
            if isinstance(n.op,ast.Add): v=a+b
            elif isinstance(n.op,ast.Sub): v=a-b
            elif isinstance(n.op,ast.Mult): v=a*b
            elif isinstance(n.op,ast.Div): v=a/b
            elif isinstance(n.op,ast.Pow) and b.denominator==1 and abs(b)<=12: v=a**int(b)
            else: raise ValueError("Unsupported operation")
            return bounded(v)
        raise ValueError("Unsupported expression")
    return visit(tree.body)

def check(answer,expected,answer_type='Exact',tolerance=0):
    if answer_type!='Exact': return typed_check(answer,expected,answer_type,tolerance)
    if not expected.strip(): return "Unverified","No approved numeric answer is available. Ask the tutor to review your reasoning."
    try:
        actual,target=number(answer),number(expected)
    except (ValueError,SyntaxError,ArithmeticError,InvalidOperation,TypeError):
        return "Unverified","This local checker supports exact real arithmetic, fractions and small integer powers. Use tutor feedback for other expressions or reasoning."
    return ("Correct","Matches the approved answer exactly.") if actual==target else ("Incorrect","Does not match the approved answer. Check your setup or ask for a hint.")


# Deliberately limited grammar: no sympify, eval, arbitrary calls, indexing,
# attributes, implicit multiplication, or user-defined functions.
def parse_typed(text, answer_type):
    import sympy as sp
    text=text.strip().replace("−","-").replace("×","*").replace("÷","/").replace("^","**")
    if len(text)>160: raise ValueError("Expression too long")
    tree=ast.parse(text,mode="eval")
    if sum(1 for _ in ast.walk(tree))>48: raise ValueError("Expression too complex")
    symbols={name:sp.Symbol(name) for name in ("x","y","z","t")}
    constants={"pi":sp.pi,"I":sp.I,"i":sp.I,"E":sp.E}
    def visit(n,depth=0):
        if depth>8: raise ValueError("Expression too nested")
        def sub(v): return visit(v,depth+1)
        if isinstance(n,ast.Constant) and type(n.value) in (int,float):
            value=Decimal(ast.get_source_segment(text,n))
            if not value.is_finite() or abs(value.adjusted())>12: raise ValueError("Number too large")
            return sp.Rational(str(value))
        if isinstance(n,ast.Name):
            if n.id in constants: return constants[n.id]
            if answer_type=="Expression" and n.id in symbols: return symbols[n.id]
            raise ValueError("Unknown symbol")
        if isinstance(n,(ast.Tuple,ast.List)) and answer_type in ("Vector","Matrix"):
            if not 1<=len(n.elts)<=6: raise ValueError("Invalid dimensions")
            return tuple(sub(v) for v in n.elts)
        if isinstance(n,ast.UnaryOp) and isinstance(n.op,(ast.UAdd,ast.USub)):
            v=sub(n.operand)
            if isinstance(v,tuple): raise ValueError("Invalid operation")
            return v if isinstance(n.op,ast.UAdd) else -v
        if isinstance(n,ast.BinOp):
            a,b=sub(n.left),sub(n.right)
            if isinstance(a,tuple) or isinstance(b,tuple): raise ValueError("Invalid operation")
            if isinstance(n.op,ast.Add): v=a+b
            elif isinstance(n.op,ast.Sub): v=a-b
            elif isinstance(n.op,ast.Mult): v=a*b
            elif isinstance(n.op,ast.Div) and b!=0: v=a/b
            elif isinstance(n.op,ast.Pow) and b.is_Integer and abs(b)<=6:
                # Bound nested powers: allow powers only of atoms.
                if not a.is_Atom: raise ValueError("Power base must be an atom")
                v=a**int(b)
            else: raise ValueError("Unsupported operation")
            if sp.count_ops(v)>32 or v.has(sp.zoo,sp.oo,-sp.oo,sp.nan): raise ValueError("Invalid expression")
            return v
        if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="sqrt" and len(n.args)==1 and not n.keywords:
            v=sub(n.args[0])
            if isinstance(v,tuple) or not v.is_Rational or abs(v)>10**12: raise ValueError("Unsupported root")
            return sp.sqrt(v)
        raise ValueError("Unsupported expression")
    result=visit(tree.body)
    if answer_type=="Vector":
        if not isinstance(result,tuple) or any(isinstance(v,tuple) for v in result): raise ValueError("Expected vector")
    elif answer_type=="Matrix":
        if not isinstance(result,tuple) or not all(isinstance(v,tuple) for v in result) or len({len(v) for v in result})!=1 or any(isinstance(x,tuple) for row in result for x in row): raise ValueError("Expected rectangular matrix")
    elif isinstance(result,tuple): raise ValueError("Expected scalar")
    if answer_type=="Numeric" and result.is_real is not True: raise ValueError("Expected real value")
    return result

def validate_expected(expected,answer_type):
    if answer_type=="Exact": return number(expected)
    return parse_typed(expected,answer_type)

def typed_check(answer,expected,answer_type,tolerance):
    import sympy as sp
    if not expected.strip(): return "Unverified","No approved answer is available."
    try:
        actual,target=parse_typed(answer,answer_type),parse_typed(expected,answer_type)
        def equal(a,b):
            if isinstance(a,tuple) or isinstance(b,tuple):
                return isinstance(a,tuple) and isinstance(b,tuple) and len(a)==len(b) and all(equal(x,y) for x,y in zip(a,b))
            delta=a-b
            if answer_type=="Numeric":
                return abs(float(delta.evalf()))<=tolerance
            if answer_type=="Expression":
                # Restricted rational/polynomial equivalence, not general
                # symbolic theorem proving; domains are not inferred.
                if len(delta.free_symbols)>2: raise ValueError("Too many variables")
                return sp.cancel(delta)==0
            return sp.expand(delta)==0
        correct=equal(actual,target)
        return ("Correct","Matches the approved answer.") if correct else ("Incorrect","Does not match the approved answer in the selected format.")
    except (ValueError,SyntaxError,ArithmeticError,TypeError,AttributeError,NotImplementedError):
        return "Unverified","Unsupported expression or answer format. Use tutor feedback to review your reasoning."
