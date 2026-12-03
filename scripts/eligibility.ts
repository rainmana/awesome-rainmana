import { resolve } from 'node:path';
import { writePrivateReview } from '../packages/eligibility/src/files.ts';
import { checkEligibility, EligibilityReviews, publicSummary } from '../packages/eligibility/src/review.ts';
import { localDatabase } from './local-d1.ts';
import { localPublication } from './local-publication.ts';
import { localSearch } from './local-search.ts';
import { localEligibility } from './local-eligibility.ts';

async function main(){
  const command=process.argv[2];if(command!=='check'&&command!=='status')throw new Error('USE_CHECK_OR_STATUS');
  const reviews=await localEligibility(resolve('.local/eligibility-d1'));
  try{
    if(command==='status'){const last=await new EligibilityReviews(reviews.db).latest();console.log(JSON.stringify({lastRecordedCheck:last?publicSummary(last):null,currentEligibility:'not_rechecked'},null,2));return;}
    const source=await localDatabase(resolve('.local/shadow-d1'));
    try{const publication=await localPublication(resolve('.local/publication-d1'));
      try{const search=await localSearch('catalog');
        try{const token=process.env.GITHUB_READ_TOKEN??process.env.GITHUB_TOKEN??process.env.GH_TOKEN;
          const result=await checkEligibility({source:source.db,publication:publication.db,search:search.db,reviews:reviews.db},{...(token?{token}:{})});
          await writePrivateReview(resolve('.local/eligibility-reviews'),result.reviewId,result.review);
          console.log(JSON.stringify({...result.summary,privatePacketWritten:true,networkProbeLimit:20,hostedWrites:0},null,2));
        }finally{await search.runtime.dispose();}
      }finally{await publication.runtime.dispose();}
    }finally{await source.runtime.dispose();}
  }finally{await reviews.runtime.dispose();}
}
try{await main();}catch(e){console.error(e instanceof Error&&/^[A-Z_]{1,70}$/.test(e.message)?e.message:'ELIGIBILITY_CHECK_FAILED');process.exitCode=1;}
