"""The diagram endpoint: what it refuses, and what it draws.

The refusal half is the security test: DOT can fetch files and embed images, and
the text comes from a model. The drawing half proves a DFA actually becomes an
SVG, and is skipped where Graphviz is not installed.
"""

import shutil

import pytest

import main


def test_a_plain_dfa_is_accepted():
    dot = 'digraph g { rankdir=LR; start [shape=point]; start -> q0; q0 -> q1 [label="a"]; }'
    assert main._diagram_dot_or_raise(dot) == dot


@pytest.mark.parametrize(
    "dot",
    [
        'digraph g { a [image="http://169.254.169.254/latest/meta-data/"]; }',
        'digraph g { a [shapefile="/etc/passwd"]; }',
        'digraph g { a [label=<b onclick="x()">hi</b>]; }',
        'digraph g { a [href="javascript:alert(1)"]; }',
        'digraph g { a [fontname="../../etc/passwd"]; }',
        'digraph g { a [label="<?xml"]; }',
        "",
    ],
)
def test_dot_that_is_not_a_drawing_is_refused(dot):
    with pytest.raises(Exception):
        main._diagram_dot_or_raise(dot)


@pytest.mark.parametrize(
    "dot",
    [
        'digraph g { node [image="x.png"]; }',
        'digraph g { a [shapefile="x"]; }',
        'digraph g { a [label=<table></table>]; }',
        'digraph g { a [URL="http://x"]; }',
    ],
)
def test_file_and_link_attributes_are_refused(dot):
    with pytest.raises(Exception):
        main._diagram_dot_or_raise(dot)


def test_an_oversized_source_is_refused():
    with pytest.raises(Exception):
        main._diagram_dot_or_raise("digraph g {" + "a -> b;" * 4000 + "}")


@pytest.mark.skipif(not shutil.which("dot"), reason="Graphviz is not installed here")
def test_a_dfa_becomes_svg():
    svg = main._render_diagram(
        'digraph g { rankdir=LR; node [shape=doublecircle]; q1; node [shape=circle]; '
        'start [shape=point]; start -> q0; q0 -> q1 [label="a"]; q1 -> q0 [label="b"]; }'
    )
    assert svg.lstrip().startswith("<?xml") or svg.lstrip().startswith("<svg")
    assert "<svg" in svg
    assert "q0" in svg and "q1" in svg
