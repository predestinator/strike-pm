use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod pyth;

declare_id!("5AkioypH1XZz2vCGaVHraCZiTSdcGoL2eedtzJARKC7E");

pub const PM_AMM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const TOKEN_METADATA_ID: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const IX_INITIALIZE_MARKET: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const IX_RESOLVE_MARKET: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];

// Lamports lent to the authority PDA so it can pay rent for the pm-AMM accounts
// it creates. Whatever is left is returned to the creator in the same instruction.
const CREATE_FLOAT: u64 = 100_000_000;

pub const MIN_WINDOW: u32 = 30;
pub const MAX_WINDOW: u32 = 3_600;

#[program]
pub mod strike {
    use super::*;

    pub fn create_market(ctx: Context<CreateMarket>, args: CreateMarketArgs) -> Result<()> {
        require!(
            (MIN_WINDOW..=MAX_WINDOW).contains(&args.settle_window),
            StrikeError::BadWindow
        );
        require!(args.strike_price > 0, StrikeError::BadStrike);

        let market_key = ctx.accounts.market.key();
        let auth_bump = ctx.bumps.authority;
        let seeds: &[&[u8]] = &[b"auth", market_key.as_ref(), &[auth_bump]];

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                system_program::Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.authority.to_account_info(),
                },
            ),
            CREATE_FLOAT,
        )?;

        let mut data = IX_INITIALIZE_MARKET.to_vec();
        args.market_id.serialize(&mut data)?;
        args.end_ts.serialize(&mut data)?;
        args.name.serialize(&mut data)?;
        args.initial_price_bps.serialize(&mut data)?;

        let a = &ctx.accounts;
        let ix = Instruction {
            program_id: PM_AMM_ID,
            accounts: vec![
                AccountMeta::new(a.authority.key(), true),
                AccountMeta::new(a.market.key(), false),
                AccountMeta::new_readonly(a.collateral_mint.key(), false),
                AccountMeta::new(a.yes_mint.key(), false),
                AccountMeta::new(a.no_mint.key(), false),
                AccountMeta::new(a.pm_vault.key(), false),
                AccountMeta::new(a.yes_metadata.key(), false),
                AccountMeta::new(a.no_metadata.key(), false),
                AccountMeta::new_readonly(TOKEN_METADATA_ID, false),
                AccountMeta::new_readonly(system_program::ID, false),
                AccountMeta::new_readonly(token::ID, false),
                AccountMeta::new_readonly(a.rent.key(), false),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                a.authority.to_account_info(),
                a.market.to_account_info(),
                a.collateral_mint.to_account_info(),
                a.yes_mint.to_account_info(),
                a.no_mint.to_account_info(),
                a.pm_vault.to_account_info(),
                a.yes_metadata.to_account_info(),
                a.no_metadata.to_account_info(),
                a.token_metadata_program.to_account_info(),
                a.system_program.to_account_info(),
                a.token_program.to_account_info(),
                a.rent.to_account_info(),
            ],
            &[seeds],
        )?;

        let leftover = ctx.accounts.authority.lamports();
        if leftover > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.system_program.key(),
                    system_program::Transfer {
                        from: ctx.accounts.authority.to_account_info(),
                        to: ctx.accounts.creator.to_account_info(),
                    },
                    &[seeds],
                ),
                leftover,
            )?;
        }

        let s = &mut ctx.accounts.strike;
        s.market = market_key;
        s.creator = ctx.accounts.creator.key();
        s.collateral_mint = ctx.accounts.collateral_mint.key();
        s.feed_id = args.feed_id;
        s.strike_price = args.strike_price;
        s.expo = args.expo;
        s.end_ts = args.end_ts;
        s.settle_window = args.settle_window;
        s.settled = false;
        s.outcome_yes = false;
        s.settle_price = 0;
        s.settle_conf = 0;
        s.settle_publish_time = 0;
        s.settled_by = Pubkey::default();
        s.bump = ctx.bumps.strike;
        s.auth_bump = auth_bump;

        emit!(MarketCreated {
            strike: s.key(),
            market: market_key,
            feed_id: s.feed_id,
            strike_price: s.strike_price,
            expo: s.expo,
            end_ts: s.end_ts,
        });
        Ok(())
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let s = &ctx.accounts.strike;
        require!(!s.settled, StrikeError::AlreadySettled);

        let info = &ctx.accounts.price_update;
        require_keys_eq!(*info.owner, pyth::RECEIVER_ID, StrikeError::BadOracleAccount);
        let price = pyth::parse_price_update(&info.try_borrow_data()?)?;

        require!(price.feed_id == s.feed_id, StrikeError::WrongFeed);
        require!(price.expo == s.expo, StrikeError::WrongExpo);
        require!(price.publish_time >= s.end_ts, StrikeError::PriceTooEarly);
        require!(
            price.publish_time <= s.end_ts + s.settle_window as i64,
            StrikeError::PriceTooLate
        );

        let outcome_yes = price.price > s.strike_price;
        let market_key = s.market;
        let seeds: &[&[u8]] = &[b"auth", market_key.as_ref(), &[s.auth_bump]];

        let mut data = IX_RESOLVE_MARKET.to_vec();
        data.push(if outcome_yes { 0 } else { 1 });
        let ix = Instruction {
            program_id: PM_AMM_ID,
            accounts: vec![
                AccountMeta::new_readonly(ctx.accounts.authority.key(), true),
                AccountMeta::new(market_key, false),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                ctx.accounts.authority.to_account_info(),
                ctx.accounts.market.to_account_info(),
            ],
            &[seeds],
        )?;

        let s = &mut ctx.accounts.strike;
        s.settled = true;
        s.outcome_yes = outcome_yes;
        s.settle_price = price.price;
        s.settle_conf = price.conf;
        s.settle_publish_time = price.publish_time;
        s.settled_by = ctx.accounts.settler.key();

        emit!(MarketSettled {
            strike: s.key(),
            market: market_key,
            outcome_yes,
            price: price.price,
            conf: price.conf,
            publish_time: price.publish_time,
        });
        Ok(())
    }

    pub fn claim_fees(ctx: Context<ClaimFees>) -> Result<()> {
        let amount = ctx.accounts.fee_vault.amount;
        require!(amount > 0, StrikeError::NothingToClaim);
        let market_key = ctx.accounts.strike.market;
        let seeds: &[&[u8]] = &[b"auth", market_key.as_ref(), &[ctx.accounts.strike.auth_bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.fee_vault.to_account_info(),
                    to: ctx.accounts.creator_token.to_account_info(),
                    authority: ctx.accounts.authority.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateMarketArgs {
    pub market_id: u64,
    pub feed_id: [u8; 32],
    pub strike_price: i64,
    pub expo: i32,
    pub end_ts: i64,
    pub settle_window: u32,
    pub initial_price_bps: u16,
    pub name: String,
}

#[account]
#[derive(InitSpace)]
pub struct StrikeMarket {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub collateral_mint: Pubkey,
    pub feed_id: [u8; 32],
    pub strike_price: i64,
    pub expo: i32,
    pub end_ts: i64,
    pub settle_window: u32,
    pub settled: bool,
    pub outcome_yes: bool,
    pub settle_price: i64,
    pub settle_conf: u64,
    pub settle_publish_time: i64,
    pub settled_by: Pubkey,
    pub bump: u8,
    pub auth_bump: u8,
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        init,
        payer = creator,
        space = 8 + StrikeMarket::INIT_SPACE,
        seeds = [b"strike", market.key().as_ref()],
        bump,
    )]
    pub strike: Account<'info, StrikeMarket>,

    /// CHECK: PDA that becomes the pm-AMM market authority. Only this program can sign for it.
    #[account(mut, seeds = [b"auth", market.key().as_ref()], bump)]
    pub authority: UncheckedAccount<'info>,

    #[account(
        init,
        payer = creator,
        associated_token::mint = collateral_mint,
        associated_token::authority = authority,
    )]
    pub fee_vault: Account<'info, TokenAccount>,

    /// CHECK: created and validated by pm-AMM
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    pub collateral_mint: Account<'info, Mint>,
    /// CHECK: created and validated by pm-AMM
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by pm-AMM
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: created and validated by pm-AMM
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    /// CHECK: created by the token metadata program
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: created by the token metadata program
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,

    /// CHECK: address checked
    #[account(address = TOKEN_METADATA_ID)]
    pub token_metadata_program: UncheckedAccount<'info>,
    /// CHECK: address checked
    #[account(address = PM_AMM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub settler: Signer<'info>,

    #[account(mut, has_one = market)]
    pub strike: Account<'info, StrikeMarket>,

    /// CHECK: PDA signer for pm-AMM
    #[account(seeds = [b"auth", market.key().as_ref()], bump = strike.auth_bump)]
    pub authority: UncheckedAccount<'info>,

    /// CHECK: pm-AMM market, bound to the strike account by has_one
    #[account(mut)]
    pub market: UncheckedAccount<'info>,

    /// CHECK: owner and layout checked in the handler
    pub price_update: UncheckedAccount<'info>,

    /// CHECK: address checked
    #[account(address = PM_AMM_ID)]
    pub pm_amm_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ClaimFees<'info> {
    pub creator: Signer<'info>,

    #[account(has_one = creator)]
    pub strike: Account<'info, StrikeMarket>,

    /// CHECK: PDA signer
    #[account(seeds = [b"auth", strike.market.as_ref()], bump = strike.auth_bump)]
    pub authority: UncheckedAccount<'info>,

    #[account(
        mut,
        associated_token::mint = strike.collateral_mint,
        associated_token::authority = authority,
    )]
    pub fee_vault: Account<'info, TokenAccount>,

    #[account(mut, token::mint = strike.collateral_mint)]
    pub creator_token: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[event]
pub struct MarketCreated {
    pub strike: Pubkey,
    pub market: Pubkey,
    pub feed_id: [u8; 32],
    pub strike_price: i64,
    pub expo: i32,
    pub end_ts: i64,
}

#[event]
pub struct MarketSettled {
    pub strike: Pubkey,
    pub market: Pubkey,
    pub outcome_yes: bool,
    pub price: i64,
    pub conf: u64,
    pub publish_time: i64,
}

#[error_code]
pub enum StrikeError {
    #[msg("Settle window must be between 30 and 3600 seconds")]
    BadWindow,
    #[msg("Strike price must be positive")]
    BadStrike,
    #[msg("Market already settled")]
    AlreadySettled,
    #[msg("Price account is not owned by the Pyth receiver")]
    BadOracleAccount,
    #[msg("Price update is malformed")]
    BadPriceUpdate,
    #[msg("Price update must be fully verified")]
    NotFullyVerified,
    #[msg("Price update is for a different feed")]
    WrongFeed,
    #[msg("Price exponent differs from the strike exponent")]
    WrongExpo,
    #[msg("Price was published before the market closed")]
    PriceTooEarly,
    #[msg("Price was published after the settle window")]
    PriceTooLate,
    #[msg("No fees to claim")]
    NothingToClaim,
}
