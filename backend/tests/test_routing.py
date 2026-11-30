"""How a question about the material is routed.

Three intents share one endpoint and must not be confused: "walk me through it"
(the default, one section per reply), "give me everything at once" (only when
asked), and "the next section" (start where the last reply stopped).
"""

import pytest

import main


@pytest.mark.parametrize(
    "question",
    [
        "Summarize this document.",
        "συνόψισε το έγγραφο",
        "Συνόψισε το PDF",
        "ανάλυσέ το αναλυτικά",
        "overview please",
        "walk me through it",
        "Analyze this document section by section, starting with the first section.",
    ],
)
def test_a_question_about_the_material_is_walked_not_dumped(question):
    assert main._asks_about_the_material(question) is True
    # The default is the walk: one section per reply.
    assert main._wants_full_coverage(question) is False


@pytest.mark.parametrize(
    "question",
    [
        "συνόψισε το έγγραφο σε μια απάντηση",
        "summarize the whole document in one answer",
        "give me all of it at once",
        "one summary please",
    ],
)
def test_one_block_is_only_when_the_reader_asks_for_it(question):
    # "all at once" is enough on its own: it says how, even without naming what.
    assert main._wants_full_coverage(question) is True


@pytest.mark.parametrize(
    "question",
    [
        "Continue with the next section: Eigenvalues",
        "next chapter please",
        "συνέχισε",
        "προχώρα",
    ],
)
def test_continue_moves_to_the_next_section(question):
    assert main._is_chapter_continue(question) is True


@pytest.mark.parametrize(
    "question",
    [
        "What is the eigenvalue on page 12?",
        "Εξήγησέ μου τον τύπο",
        "why does the loop stop",
    ],
)
def test_a_narrow_question_is_not_a_walk(question):
    assert main._asks_about_the_material(question) is False
    assert main._is_chapter_continue(question) is False


def test_chapter_named_by_the_reader_wins_over_the_walk():
    chapters = [
        {"title": "Εισαγωγή", "start_page": 1, "end_page": 3},
        {"title": "Ιδιοτιμές", "start_page": 4, "end_page": 9},
    ]
    assert main._names_one_chapter("summarize chapter 2", chapters) is True
    assert main._names_one_chapter("summarize the document", chapters) is False
