import { readPokeConfig, MarketingError } from './scripts/marketing/poke-config.mjs';
import { sendPostPackage } from './scripts/marketing/post-package.mjs';
import { postOfficeChat } from './scripts/marketing/office.mjs';

const [folder, ...extra] = process.argv.slice(2);
if (!folder || extra.length) {
  console.error('Usage: node send-post-to-poke.mjs <post folder>');
  process.exitCode = 2;
} else {
  try {
    const { postId } = await sendPostPackage(folder, {
      loadConfig: () => readPokeConfig(import.meta.dirname),
      postChat: postOfficeChat,
    });
    console.log(`MKT: đã gửi bài ${postId} cho Poke`);
  } catch (error) {
    const note = error instanceof MarketingError ? error.message : 'Không hoàn tất được việc gửi bài cho Poke.';
    console.error(note);
    await postOfficeChat(`MKT: lỗi gửi bài. ${note}`).catch(() => {
      console.error('Không báo được lỗi vào chat office.');
    });
    process.exitCode = 1;
  }
}
