"""How a question about the material is routed.

Two intents share one endpoint and must not be confused: "tell me about the whole
thing" (one answer, read from every section) and "the next section" (start where
the last reply stopped). A narrow question is neither.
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
        "analyze this document",
        "explain this pdf",
        "overview please",
        "walk me through it",
        "Analyze this document: every section, explained in plain words.",
        # Covering every section in one answer is what these ask for.
        "section by section",
        "ενότητα προς ενότητα",
    ],
)
def test_a_question_about_the_material_reads_all_of_it(question):
    assert main._asks_about_the_material(question) is True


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
def test_a_narrow_question_is_not_a_whole_document_request(question):
    assert main._asks_about_the_material(question) is False
    assert main._is_chapter_continue(question) is False


def test_chapter_named_by_the_reader_wins_over_the_whole_document():
    chapters = [
        {"title": "Εισαγωγή", "start_page": 1, "end_page": 3},
        {"title": "Ιδιοτιμές", "start_page": 4, "end_page": 9},
    ]
    assert main._names_one_chapter("summarize chapter 2", chapters) is True
    assert main._names_one_chapter("summarize the document", chapters) is False
