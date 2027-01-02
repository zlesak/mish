import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import { ChapterOutlineSource, ChaptersPublicApi } from '../chapters';
import { QuizzesForAssessment } from './ports';

/** Where in the chapter the text that explains a question stands, by the subchapter's current name. */
export interface TextPlace {
  readonly chapterId: string;
  readonly subchapterId: string;
  readonly subchapterName: string;
}

interface Scored {
  readonly items?: readonly { readonly questionId: string; readonly outcome?: string }[];
}

/**
 * QZ-094: puts `textPlace` on the questions of a scored view that did not succeed. Everything is taken as it is now:
 * the quiz's chapter and choice, the caller's right to read the chapter, and the subchapter's name. Where any of these
 * is missing, nothing is added, so a link never leads nowhere and nothing is told of a chapter the caller cannot read.
 * Only the outcome decides, which the view says anyway: hidden right answers stay hidden. No view of a running attempt
 * passes through here.
 */
@Injectable()
export class TextPlaces {
  constructor(
    private readonly quizzes: QuizzesForAssessment,
    private readonly chapters: ChaptersPublicApi,
    private readonly outlines: ChapterOutlineSource,
  ) {}

  async add<V extends object>(quizId: string, view: V, principal: Principal): Promise<V> {
    // A result's summary has no questions.
    const { items } = view as Scored;
    if (items === undefined || items.every((i) => i.outcome === 'correct')) return view;
    const places = await this.quizzes.textPlaces(quizId);
    if (places === null) return view;
    const { chapterId, subchapters } = places;
    if ((await this.chapters.filterReadable(principal, [chapterId])).length === 0) return view;
    const outline = await this.outlines.getOutline(chapterId);
    const names = new Map(outline?.subchapters.map((s) => [s.id, s.title]));
    return {
      ...view,
      items: items.map((item) => {
        const subchapterId = subchapters.get(item.questionId);
        const subchapterName = subchapterId === undefined ? undefined : names.get(subchapterId);
        if (item.outcome === 'correct' || subchapterId === undefined || !subchapterName) return item;
        const textPlace: TextPlace = { chapterId, subchapterId, subchapterName };
        return { ...item, textPlace };
      }),
    };
  }
}
